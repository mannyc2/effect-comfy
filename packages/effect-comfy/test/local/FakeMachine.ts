/**
 * A computer with one port, Docker and a ComfyUI, for the tests of
 * `effect-comfy/local`. It answers the commands `docker` and `start.py` as those
 * do, and the port as a ComfyUI with the add-on does while one runs.
 */
import {
  Array,
  DateTime,
  Deferred,
  type Duration,
  Effect,
  Fiber,
  FileSystem,
  Latch,
  Layer,
  Option,
  Path,
  Predicate,
  Queue,
  Record,
  Ref,
  Sink,
  Stream
} from "effect"
import { HttpClient, HttpClientError, type HttpClientRequest, HttpClientResponse } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

/** What answers at the port once a ComfyUI runs: one with the add-on, one without it, or no ComfyUI. */
export type Serves = "on demand" | "without the add-on" | "something else"

/** A ComfyUI that was started. */
interface Running {
  readonly ended: Deferred.Deferred<number>
  /** What answers for it, which is nothing while it starts. */
  readonly answers: Ref.Ref<Option.Option<Serves>>
  /** Whether it says that it stays, which it does not while it stops. */
  readonly stays: Ref.Ref<boolean>
}

interface Container {
  readonly id: string
  readonly running: Running
  readonly state: "created" | "running" | "exited"
  readonly created: DateTime.Utc
  readonly ours: boolean
}

export interface Machine {
  /** What a ComfyUI that is started from now on does: answers so, never answers, or ends at once with this code. */
  readonly next: (then: Serves | "nothing" | number) => Effect.Effect<void>
  /** Starts one as another program does. It answers so once `ready` is run. */
  readonly startedElsewhere: (serves: Serves) => Effect.Effect<{ readonly ready: Effect.Effect<void> }>
  /** Starts one by hand, which neither Docker nor the starter knows of. */
  readonly startedByHand: (serves: Serves) => Effect.Effect<void>
  /** Waits until a program waits for the one that runs to end, for the next time that one does. */
  readonly waited: Effect.Effect<void>
  /** While it is closed, a ComfyUI takes requests and does not answer them, as a busy one. */
  readonly answering: Latch.Latch
  /** Has the one that runs say that it is stopping. */
  readonly stopping: Effect.Effect<void>
  /** Ends the one that runs, as it does by itself. */
  readonly end: Effect.Effect<void>
  /** Puts a container of the name there that somebody else made. */
  readonly foreign: (state: "created" | "exited") => Effect.Effect<void>
  /** Puts one there that was made this long ago and is not started. */
  readonly created: (ago: Duration.Input) => Effect.Effect<void>
  /** Has Docker make the next containers and fail to start them, as for a port in use. */
  readonly portInUse: Effect.Effect<void>
  /** Every command line that was run, but for those that only look. */
  readonly commands: Effect.Effect<ReadonlyArray<ReadonlyArray<string>>>
  /** The variables given to the last command. */
  readonly env: Effect.Effect<Readonly<Record<string, string>>>
  /** How often a ComfyUI was greeted. */
  readonly greetings: Effect.Effect<number>
}

const encode = (text: string) => new TextEncoder().encode(`${text}\n`)

interface Said {
  readonly code: number
  readonly text: string
  /** What it prints as its answer before it fails. */
  readonly answer?: string
}

const said = (code: number, text: string) => Effect.succeed<Said>({ code, text })

const respond = (request: HttpClientRequest.HttpClientRequest, status: number, body: unknown) =>
  HttpClientResponse.fromWeb(request, Response.json(body, { status }))

const looks: ReadonlySet<string> = new Set(["image inspect", "container inspect", "wait", "logs"])

export const make = Effect.fnUntraced(function* (options?: {
  /** The files there are, for a folder's Python. */
  readonly files?: ReadonlyArray<string> | undefined
  /** The image's own command, as `docker image inspect` prints it. */
  readonly command?: string | undefined
}) {
  const then = yield* Ref.make<Serves | "nothing" | number>("on demand")
  const starts = yield* Ref.make(true)
  const container = yield* Ref.make(Option.none<Container>())
  const byHand = yield* Ref.make(Option.none<Serves>())
  const ids = yield* Ref.make(0)
  const greetings = yield* Ref.make(0)
  const commands = yield* Ref.make<ReadonlyArray<ReadonlyArray<string>>>([])
  const env = yield* Ref.make<Readonly<Record<string, string>>>({})
  const answering = yield* Latch.make(true)
  const waits = yield* Queue.unbounded<true>()

  const begin = Effect.fnUntraced(function* (serves: Serves | "nothing" | number) {
    const ended = yield* Deferred.make<number>()
    const answers = yield* Ref.make(
      serves === "nothing" || Predicate.isNumber(serves) ? Option.none<Serves>() : Option.some(serves)
    )
    const running: Running = { ended, answers, stays: yield* Ref.make(true) }
    const id = `c${yield* Ref.updateAndGet(ids, (count) => count + 1)}`
    yield* Ref.set(container, Option.some({ id, running, state: "running", created: yield* DateTime.now, ours: true }))
    if (Predicate.isNumber(serves)) {
      yield* endWith(serves)
    }
    return running
  })
  const endWith = (code: number) =>
    Effect.flatMap(Ref.get(container), (found) =>
      Option.match(found, {
        onNone: () => Effect.void,
        onSome: (one) =>
          Effect.andThen(
            Ref.set(container, Option.some({ ...one, state: "exited" })),
            Deferred.succeed(one.running.ended, code)
          )
      })
    )
  const change = (to: Partial<Container>) =>
    Ref.update(container, (found) => Option.map(found, (one): Container => ({ ...one, ...to })))
  const endOf = ({ ended }: Running) => Effect.andThen(Queue.offer(waits, true), Deferred.await(ended))
  const there = Effect.map(Ref.get(container), (found) => Option.filter(found, ({ state }) => state === "running"))

  const docker = Effect.fnUntraced(function* (args: ReadonlyArray<string>) {
    const found = yield* Ref.get(container)
    const [first = "", second = ""] = args
    switch (first) {
      case "image": {
        return Array.last(args).pipe(Option.contains("missing"))
          ? yield* said(1, "Error response from daemon: No such image: missing")
          : yield* said(0, options?.command ?? "null")
      }
      case "container": {
        if (Option.isNone(found)) {
          return yield* said(1, "Error: No such container")
        }
        if (second === "inspect") {
          const { created, id, ours, state } = found.value
          return yield* said(0, `${id} ${state} ${ours ? "ours" : ""} "${DateTime.formatIso(created)}"`)
        }
        if (!Array.contains(args, found.value.id)) {
          return yield* said(1, "Error: No such container")
        }
        yield* Ref.set(container, Option.none())
        return yield* said(0, "")
      }
      case "run": {
        if (Option.isSome(found)) {
          return yield* said(
            125,
            'Conflict. The container name "/effect-comfy-8188" is already in use by container "a1".'
          )
        }
        if (!(yield* Ref.get(starts))) {
          yield* begin("nothing")
          yield* change({ state: "created" })
          const id = Option.match(yield* Ref.get(container), { onNone: () => "", onSome: (one) => one.id })
          return { code: 125, answer: id, text: "Bind for 127.0.0.1:8188 failed: port is already allocated" }
        }
        yield* begin(yield* Ref.get(then))
        return yield* said(0, Option.match(yield* Ref.get(container), { onNone: () => "", onSome: ({ id }) => id }))
      }
      case "wait": {
        return Option.isNone(found)
          ? yield* said(1, "Error: No such container")
          : { code: 0, text: `${yield* endOf(found.value.running)}` }
      }
      case "logs": {
        return yield* said(0, "the end of ComfyUI's log")
      }
      case "stop": {
        yield* endWith(0)
        return yield* said(0, "")
      }
      default: {
        return yield* Effect.die(`this Docker has no ${first}`)
      }
    }
  })

  const starter = Effect.fnUntraced(function* ([, what]: ReadonlyArray<string>) {
    const before = yield* there
    if (what === "stop") {
      yield* endWith(0)
      return yield* said(Option.isSome(before) ? 0 : 3, "")
    }
    const one = Option.isSome(before) ? before.value.running : yield* begin(yield* Ref.get(then))
    const code = yield* endOf(one)
    return { code: Option.isSome(before) ? 3 : code, text: "the end of ComfyUI's log" }
  })

  const spawner = ChildProcessSpawner.make(
    Effect.fnUntraced(function* (command) {
      if (!ChildProcess.isStandardCommand(command)) {
        return yield* Effect.die("effect-comfy/local pipes no programs")
      }
      const { command: program } = command
      const args = Array.filter(command.args, (word) => Predicate.isString(word))
      const [first = "", second = ""] = args
      if (!looks.has(first) && !looks.has(`${first} ${second}`)) {
        yield* Ref.update(commands, (all) => [...all, [program, ...args]])
      }
      yield* Ref.set(
        env,
        Record.filter(command.options.env ?? {}, (value) => Predicate.isString(value))
      )
      const running = yield* Effect.forkScoped(program === "docker" ? docker(args) : starter(args))
      const answer = Fiber.join(running)
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.map(answer, ({ code }) => ChildProcessSpawner.ExitCode(code)),
        exitStatus: Effect.map(answer, ({ code }) => ({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(code) })),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        stdin: Sink.drain,
        stdout: Stream.fromEffect(
          Effect.map(answer, ({ answer: before = "", code, text }) => encode(code === 0 ? text : before))
        ),
        // Docker warns of a setting it cannot read, and goes on.
        stderr: Stream.fromEffect(Effect.map(answer, ({ code, text }) => encode(code === 0 ? "WARNING: a" : text))),
        all: Stream.fromEffect(Effect.map(answer, ({ text }) => encode(text))),
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        unref: Effect.succeed(Effect.void)
      })
    })
  )

  const http = HttpClient.make((request, url) =>
    Effect.gen(function* () {
      const running = Option.map(yield* there, ({ running: each }) => each)
      const answers = Option.isSome(running) ? yield* Ref.get(running.value.answers) : yield* Ref.get(byHand)
      if (Option.isNone(answers)) {
        return yield* new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, description: "connect ECONNREFUSED" })
        })
      }
      yield* answering.await
      if (url.pathname === "/api/effect_comfy/greet" && answers.value === "on demand") {
        yield* Ref.update(greetings, (count) => count + 1)
        const stays = Option.isSome(running) ? yield* Ref.get(running.value.stays) : true
        return respond(request, 200, { version: "0.2.0", protocol: 1, onDemand: true, stays })
      }
      return url.pathname === "/api/system_stats" && answers.value !== "something else"
        ? respond(request, 200, {})
        : respond(request, 404, {})
    })
  )

  const files = options?.files ?? []
  const layer = Layer.mergeAll(
    Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
    Layer.succeed(HttpClient.HttpClient, http),
    FileSystem.layerNoop({ exists: (file) => Effect.succeed(Array.contains(files, file)) }),
    Path.layer
  )
  const machine: Machine = {
    next: (serves) => Ref.set(then, serves),
    startedElsewhere: (serves) =>
      Effect.map(begin("nothing"), ({ answers }) => ({ ready: Ref.set(answers, Option.some(serves)) })),
    startedByHand: (serves) => Ref.set(byHand, Option.some(serves)),
    answering,
    waited: Effect.asVoid(Queue.take(waits)),
    stopping: Effect.flatMap(there, (one) =>
      Option.match(one, { onNone: () => Effect.void, onSome: ({ running }) => Ref.set(running.stays, false) })
    ),
    end: endWith(0),
    foreign: (state) => Effect.andThen(begin("nothing"), change({ ours: false, state })),
    created: (ago) =>
      Effect.gen(function* () {
        yield* begin("nothing")
        yield* change({ state: "created", created: DateTime.subtractDuration(yield* DateTime.now, ago) })
      }),
    portInUse: Ref.set(starts, false),
    commands: Ref.get(commands),
    env: Ref.get(env),
    greetings: Ref.get(greetings)
  }
  return { machine, layer }
})
