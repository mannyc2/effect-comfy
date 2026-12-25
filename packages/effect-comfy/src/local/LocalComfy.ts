/**
 * A ComfyUI on this computer that starts when a program needs it, and stops
 * when none does.
 *
 * `docker` or `folder` says where ComfyUI is, and `layer` makes it a
 * `ComfyConnection`. It uses the ComfyUI that answers at the port, or starts one
 * and waits until it is ready.
 *
 * **It goes on after the program**, so that the next one finds it ready with its
 * models loaded. Programs that use the same port share one ComfyUI, also when
 * they start at the same time.
 *
 * **It takes care of itself.** After `unloadAfter` without a prompt or a call it
 * takes the models out of the memory, which gives the GPU back. After `stopAfter` in which
 * nothing ran and nobody was connected, it stops. ComfyUI's editor is connected
 * while it is open in a browser, a `NodeSession` while it is open, and a program
 * while it runs a workflow or listens to ComfyUI, and for a minute after. The
 * next call of a program that goes on for longer starts ComfyUI again.
 *
 * ComfyUI does this itself, with the `effect-comfy-bridge` add-on that this
 * package brings and has it load, so nothing else keeps running and your
 * installation stays as it is. With the add-on, single nodes
 * (`effect-comfy/session`) work too.
 *
 * It needs Linux or a Mac. On a Mac, Docker gives ComfyUI no GPU, so use a
 * folder there.
 *
 * @since 0.0.10
 */
import { Duration, Effect, Exit, type FileSystem, Formatter, Layer, Option, type Path, Schedule } from "effect"
import { HttpClient, HttpClientError } from "effect/http"
import type { ChildProcessSpawner } from "effect/process"
import type { Socket } from "effect/socket"
import * as ComfyConnection from "../ComfyConnection.ts"
import { InvalidOption } from "../ComfyConnection.ts"
import { ComfyRequestError, ComfyUnreachable } from "../ComfyError.ts"
import { IfRunning } from "../internal/ifRunning.ts"
import * as AddOn from "./internal/addOn.ts"
import * as Engine from "./internal/engine.ts"
import { ComfyNotStarted, type LauncherFailed } from "./LocalError.ts"

/**
 * What a ComfyUI in Docker and one in a folder have in common.
 *
 * @since 0.0.10
 * @category models
 */
export interface Options {
  /**
   * The port on this computer to use ComfyUI at, 8188 by default. Only programs
   * on this computer reach it.
   */
  readonly port?: number | undefined
  /** How long after the last prompt or call the models leave the memory. Defaults to 5 minutes. */
  readonly unloadAfter?: Duration.Input | undefined
  /** How long after its last use ComfyUI stops. Defaults to 30 minutes. */
  readonly stopAfter?: Duration.Input | undefined
  /** How long ComfyUI may take to start. Defaults to 5 minutes. */
  readonly startTimeout?: Duration.Input | undefined
}

/**
 * @since 0.0.10
 * @category models
 */
export interface DockerOptions extends Options {
  /** An image that runs ComfyUI and is on this computer: it is not downloaded. */
  readonly image: string
  /**
   * What `docker run` is given before the image, such as `["--gpus", "all"]`
   * and `["--volume", "/my/models:/comfyui/models:ro"]`.
   *
   * A stopped container is removed before the next one starts, with what ComfyUI
   * wrote in it. So mount a folder for all that should stay, such as ComfyUI's
   * `output` and `user` folders.
   *
   * Leave the network as it is. With `--network host`, everyone who reaches this
   * computer over the network reaches ComfyUI.
   */
  readonly options?: ReadonlyArray<string> | undefined
  /**
   * What `docker run` is given after the image, in place of the image's own
   * command. ComfyUI's arguments go here when the image has an entry point that
   * passes them on.
   */
  readonly args?: ReadonlyArray<string> | undefined
}

/**
 * @since 0.0.10
 * @category models
 */
export interface FolderOptions extends Options {
  /** The folder that ComfyUI's `main.py` is in. */
  readonly path: string
  /**
   * The Python that ComfyUI runs with. Defaults to the one in the folder's
   * `.venv` or `venv`, or else `python3`.
   */
  readonly python?: string | undefined
  /** ComfyUI's own arguments, such as `["--lowvram"]`. */
  readonly args?: ReadonlyArray<string> | undefined
}

/**
 * Where a ComfyUI is and how long it stays. `docker` and `folder` make one.
 *
 * @since 0.0.10
 * @category models
 */
export interface LocalComfy {
  /** Where to reach it once it runs. */
  readonly baseUrl: URL
  readonly port: number
  readonly options: Options
  /** @internal */
  readonly engine: Engine.Engine
}

/**
 * What starting, using and stopping it needs, beside a way to send requests.
 *
 * @since 0.0.10
 * @category models
 */
export type Platform = ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path

const make = (options: Options, engineAt: (port: number) => Engine.Engine): LocalComfy => {
  const port = options.port ?? 8188
  return { baseUrl: new URL(`http://127.0.0.1:${port}`), port, options, engine: engineAt(port) }
}

/**
 * A ComfyUI in a Docker container.
 *
 * @since 0.0.10
 * @category constructors
 */
export const docker = ({ args, image, options, ...rest }: DockerOptions): LocalComfy =>
  make(rest, (port) => Engine.docker({ image, options: options ?? [], args: Option.fromNullishOr(args) }, port))

/**
 * A ComfyUI in a folder of this computer.
 *
 * @since 0.0.10
 * @category constructors
 */
export const folder = ({ args, path, python, ...rest }: FolderOptions): LocalComfy =>
  make(rest, (port) => Engine.folder({ path, python: Option.fromNullishOr(python), args: args ?? [] }, port))

const timeOf = (option: string, value: Duration.Input) =>
  Option.match(
    Option.filter(Duration.fromInput(value), (time) => Duration.isFinite(time) && Duration.isPositive(time)),
    {
      onNone: () =>
        Effect.die(
          new InvalidOption({ option, value: Formatter.format(value), expected: "a finite duration above zero" })
        ),
      onSome: (time) => Effect.succeed(time)
    }
  )

const defaultStopAfter = Duration.minutes(30)

const root = (self: LocalComfy): string => `http://127.0.0.1:${self.port}`

/**
 * Has ComfyUI running and ready: the one that answers at the port, or else a new
 * one. Gives whether it started one.
 *
 * A ComfyUI that was started some other way is used as it is, and does not stop
 * when it is idle.
 *
 * @since 0.0.10
 * @category lifecycle
 */
export const start: (
  self: LocalComfy
) => Effect.Effect<boolean, ComfyNotStarted | LauncherFailed, HttpClient.HttpClient | Platform> = Effect.fnUntraced(
  function* (self) {
    const { engine, options, port } = self
    const unloadAfter = yield* timeOf("unloadAfter", options.unloadAfter ?? "5 minutes")
    const stopAfter = yield* timeOf("stopAfter", options.stopAfter ?? defaultStopAfter)
    const startTimeout = yield* timeOf("startTimeout", options.startTimeout ?? "5 minutes")
    const failed = (reason: ComfyNotStarted["reason"], log = "") => new ComfyNotStarted({ reason, port, log })
    const greeting = AddOn.greet(root(self))

    const inTime = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.timeoutOrElse(effect, {
        duration: startTimeout,
        orElse: () => Effect.fail(failed("TimedOut", engine.logs))
      })

    // Nothing takes the request while ComfyUI starts, nor once it has stopped. A
    // ComfyUI that takes it and is slow to answer is there, and busy.
    const staying = Effect.gen(function* () {
      const answer = yield* greeting
      if (Option.isNone(answer)) {
        return Option.none()
      }
      if (!answer.value.comfyUI) {
        return yield* failed("OtherServer")
      }
      return answer.value.stays ? Option.some(answer.value) : Option.none()
    })
    const found = yield* inTime(staying)
    if (Option.isSome(found)) {
      // Somebody else's, unless a program that started one without the add-on was
      // ended before it could see that. Nothing would stop that one.
      const isLeftOver = !found.value.onDemand && (yield* inTime(Effect.orElseSucceed(engine.stop, () => false)))
      return isLeftOver ? yield* failed("WithoutAddOn") : false
    }

    const answers = Effect.repeat(staying, {
      until: (answer) => Option.isSome(answer),
      schedule: Schedule.spaced("250 millis")
    })
    yield* Effect.logInfo(`Nothing answers at port ${port}, so ComfyUI is being started`)
    const run = engine.run(AddOn.times(unloadAfter, stopAfter))
    // One that somebody else had started, or that was stopping, has ended: then
    // this program starts the next.
    const ends: Effect.Effect<never, ComfyNotStarted | LauncherFailed, Platform> = Effect.flatMap(
      run,
      ({ log, started }) => (started ? Effect.fail(failed("Ended", log)) : ends)
    )
    const answer = yield* inTime(Effect.raceFirst(answers, ends))
    if (Option.exists(answer, (each) => !each.onDemand)) {
      // Nobody would stop it.
      yield* engine.stop
      return yield* failed("WithoutAddOn")
    }
    return true
  }
)

/**
 * Stops the ComfyUI that `start` or a layer started at this port, whoever uses
 * it, and waits until it has. Gives whether there was one: a ComfyUI that was
 * started some other way goes on.
 *
 * @since 0.0.10
 * @category lifecycle
 */
export const stop = (self: LocalComfy): Effect.Effect<boolean, LauncherFailed, Platform> => self.engine.stop

// How long an answer of ComfyUI's stands for its being there. It stays for at
// least `stopAfter` once it has answered.
const standsFor = (self: LocalComfy) =>
  Effect.map(timeOf("stopAfter", self.options.stopAfter ?? defaultStopAfter), (stopAfter) =>
    Duration.min(Duration.seconds(5), Duration.times(stopAfter, 0.5))
  )

/**
 * A connection to ComfyUI that has it running for every call: a call starts it
 * when it has not started yet, or has stopped since. For a program that goes on
 * for long and may not need ComfyUI, such as a server.
 *
 * What is only about the ComfyUI that runs does not start one: `WatchPrompt`, the
 * checks on the queue after the first, a session's calls once it is open, a host's
 * `/readyz`, and the calls you mark with `ComfyClient.ifRunning`. They fail while
 * it is stopped, as with any other ComfyUI.
 *
 * A call waits while ComfyUI starts. When it cannot start, the call fails as it
 * does when ComfyUI cannot be reached, and the reason is logged. `start` fails
 * with the reason.
 *
 * With a `NodeSession`, use `layer`: a session gives up on a call that takes
 * longer than `unreachableAfter`, which ComfyUI's start can.
 *
 * @since 0.0.10
 * @category layers
 */
export const layerLazy = (
  self: LocalComfy,
  options?: Omit<ComfyConnection.Options, "baseUrl">
): Layer.Layer<
  ComfyConnection.ComfyConnection,
  never,
  HttpClient.HttpClient | Platform | Socket.WebSocketConstructor
> =>
  Layer.effect(
    ComfyConnection.ComfyConnection,
    Effect.gen(function* () {
      const connection = yield* ComfyConnection.ComfyConnection
      const context = yield* Effect.context<HttpClient.HttpClient | Platform>()
      const stands = yield* standsFor(self)
      // Calls at the same time wait for the same start.
      // oxlint-disable-next-line effect/noInterruptibleMemo -- a start that is given up leaves ComfyUI starting, and the next one waits for that ComfyUI
      const running = yield* Effect.cachedWithTTL(
        start(self).pipe(
          Effect.tapError(({ message }) => Effect.logError(message)),
          Effect.provideContext(context)
        ),
        (exit) => (Exit.isSuccess(exit) ? stands : 0)
      )
      const ready = Effect.flatMap(IfRunning, (only) => (only ? Effect.void : running))
      return ComfyConnection.ComfyConnection.of({
        ...connection,
        // Before the request is sent, so that none is sent twice.
        http: HttpClient.transform(connection.http, (answer, request) =>
          ready.pipe(
            Effect.mapError(
              (cause) =>
                new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request, cause }) })
            ),
            Effect.andThen(answer)
          )
        ),
        events: ready.pipe(
          Effect.mapError(() => new ComfyRequestError({ reason: new ComfyUnreachable({}) })),
          Effect.andThen(connection.events)
        )
      })
    })
  ).pipe(Layer.provide(ComfyConnection.layer({ closeAfter: "1 minute", ...options, baseUrl: self.baseUrl })))

/**
 * `layerLazy`, with ComfyUI started before the program begins, so that a
 * ComfyUI that cannot start fails the layer with the reason.
 *
 * When the layer closes, ComfyUI stays for the next program, until it has been
 * idle for `stopAfter`.
 *
 * @since 0.0.10
 * @category layers
 */
export const layer = (
  self: LocalComfy,
  options?: Omit<ComfyConnection.Options, "baseUrl">
): Layer.Layer<
  ComfyConnection.ComfyConnection,
  ComfyNotStarted | LauncherFailed,
  HttpClient.HttpClient | Platform | Socket.WebSocketConstructor
> => Layer.unwrap(Effect.as(start(self), layerLazy(self, options)))
