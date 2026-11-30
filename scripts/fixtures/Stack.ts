/**
 * The stack fixtures are recorded from (`scripts/comfyui/compose.yaml`): a
 * clean ComfyUI, and a headless Chrome on the same network that opens
 * ComfyUI's editor.
 *
 * `layer` starts it with `docker compose`, from scratch each time so every
 * recording starts from the same empty server, and stops it with the scope
 * unless asked to keep it. Docker reads `DOCKER_CONTEXT` itself, so the stack
 * can run on another machine; `ssh` then forwards its ports, which compose
 * binds to that machine's loopback only, through a tunnel that lives as long
 * as the scope.
 */
import { Context, Duration, Effect, Layer, Option, Schedule, Schema } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

export class StackError extends Schema.TaggedError<StackError, { readonly brand: unique symbol }>()("StackError", {
  step: Schema.String,
  message: Schema.String
}) {}

export class Stack extends Context.Service<
  Stack,
  {
    /** ComfyUI, as this machine reaches it. */
    readonly comfyui: URL
    /** Chrome's DevTools, as this machine reaches it. */
    readonly devtools: URL
    /** ComfyUI, as Chrome reaches it on the compose network. */
    readonly comfyuiForChrome: URL
  }
>()("scripts/fixtures/Stack") {}

export interface Options {
  /** The compose file. */
  readonly compose: string
  /** Leave the stack running when the scope closes. */
  readonly keep: boolean
  /** Reach the Docker host through an SSH tunnel to this host. */
  readonly ssh: Option.Option<string>
  /** The local ports the tunnel forwards; without one, the ports compose binds. */
  readonly ports: { readonly comfyui: number; readonly devtools: number }
}

/** The ports `compose.yaml` binds on the Docker host's loopback. */
export const composePorts = { comfyui: 18288, devtools: 19222 } as const

// How long a fresh container takes to answer: ComfyUI imports torch and
// every node module before it listens.
const startTimeout = Duration.minutes(5)

const run = Effect.fnUntraced(function* (step: string, command: ChildProcess.Command) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const code = yield* Effect.mapError(
    spawner.exitCode(command),
    (error) => new StackError({ step, message: error.message })
  )
  if (code !== ChildProcessSpawner.ExitCode(0)) {
    return yield* new StackError({ step, message: `exited with ${code}` })
  }
  return code
})

const compose = (file: string, args: ReadonlyArray<string>) =>
  ChildProcess.make("docker", ["compose", "--file", file, ...args], { stdout: "inherit", stderr: "inherit" })

// Waits until `url` answers 200, for as long as a cold start takes.
const answers = Effect.fnUntraced(function* (url: URL) {
  const http = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)
  yield* http.execute(HttpClientRequest.get(url)).pipe(
    Effect.retry({ schedule: Schedule.spaced("1 second"), times: Duration.toSeconds(startTimeout) }),
    Effect.mapError((error) => new StackError({ step: `wait for ${url.href}`, message: error.message }))
  )
})

const localUrl = (port: number) => new URL(`http://127.0.0.1:${port}/`)

// `ssh -L`: a local port to a port on the Docker host's loopback.
const forward = (local: number, remote: number) => ["-L", `${local}:127.0.0.1:${remote}`]

/**
 * Starts the stack and the tunnel, and waits until both servers answer.
 */
export const layer = (
  options: Options
): Layer.Layer<Stack, StackError, ChildProcessSpawner.ChildProcessSpawner | HttpClient.HttpClient> =>
  Layer.effect(
    Stack,
    Effect.gen(function* () {
      const down = run("docker compose down", compose(options.compose, ["down", "--volumes"])).pipe(
        Effect.catch((error) => Effect.logWarning("Could not stop the fixture stack", error))
      )
      yield* Effect.acquireRelease(
        Effect.andThen(
          Effect.logInfo("Starting the fixture stack (a clean ComfyUI and Chrome)"),
          run(
            "docker compose up",
            compose(options.compose, ["up", "--build", "--detach", "--wait", "--force-recreate"])
          )
        ).pipe(
          // A stack that failed to start can still leave containers behind,
          // and there is nothing to keep.
          Effect.onError(() => down)
        ),
        () => (options.keep ? Effect.logInfo("Leaving the fixture stack running (--keep)") : down)
      )

      const ports = yield* Option.match(options.ssh, {
        onNone: () => Effect.succeed(composePorts),
        onSome: (host) =>
          Effect.gen(function* () {
            const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
            // Killed when the scope closes.
            yield* spawner
              .spawn(
                ChildProcess.make(
                  "ssh",
                  [
                    "-N",
                    "-o",
                    "ExitOnForwardFailure=yes",
                    "-o",
                    "ServerAliveInterval=10",
                    ...forward(options.ports.comfyui, composePorts.comfyui),
                    ...forward(options.ports.devtools, composePorts.devtools),
                    host
                  ],
                  { stdout: "inherit", stderr: "inherit" }
                )
              )
              .pipe(Effect.mapError((error) => new StackError({ step: "ssh tunnel", message: error.message })))
            yield* Effect.logInfo(`Tunnelling to the Docker host through ${host}`)
            return options.ports
          })
      })

      const comfyui = localUrl(ports.comfyui)
      const devtools = localUrl(ports.devtools)
      yield* Effect.all([answers(new URL("system_stats", comfyui)), answers(new URL("json/version", devtools))], {
        concurrency: 2
      })
      return Stack.of({ comfyui, devtools, comfyuiForChrome: new URL("http://comfyui:8188/") })
    })
  )
