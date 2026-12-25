/**
 * The two ways to run a ComfyUI that goes on after the program that started it:
 * a Docker container, and a folder with ComfyUI in it.
 */
import {
  Array,
  DateTime,
  Duration,
  Effect,
  FileSystem,
  Option,
  Path,
  type PlatformError,
  Record,
  Schedule,
  Schema,
  Stream,
  String
} from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { LauncherFailed } from "../LocalError.ts"
import * as AddOn from "./addOn.ts"

type Env = Readonly<Record<string, string>>

export interface Docker {
  readonly image: string
  readonly options: ReadonlyArray<string>
  readonly args: Option.Option<ReadonlyArray<string>>
}

export interface Folder {
  readonly path: string
  readonly python: Option.Option<string>
  readonly args: ReadonlyArray<string>
}

/** A ComfyUI that has ended: whether this call had started it, and the end of its log. */
export interface Ended {
  readonly started: boolean
  readonly log: string
}

type Needs = ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path

export interface Engine {
  /**
   * Starts ComfyUI, unless it is there already, and waits until it ends.
   * Interrupting this leaves ComfyUI running. `env` is for ComfyUI.
   */
  readonly run: (env: Env) => Effect.Effect<Ended, LauncherFailed, Needs>
  /** Stops the ComfyUI that `run` started as Ctrl-C does, and waits until it has. Gives whether there was one. */
  readonly stop: Effect.Effect<boolean, LauncherFailed, Needs>
  /** Tells a person where its log is. */
  readonly logs: string
}

interface Said {
  readonly code: number
  readonly text: string
}

interface Answered extends Said {
  /** What it printed as its answer, also when it failed after that. */
  readonly answer: string
}

const textOf = <E>(output: Stream.Stream<Uint8Array, E>) =>
  Effect.map(Stream.mkString(Stream.decodeText(output)), (text) => String.trim(text))

const use = <A>(
  command: string,
  args: ReadonlyArray<string>,
  env: Env,
  read: (running: ChildProcessSpawner.ChildProcessHandle) => Effect.Effect<A, PlatformError.PlatformError>
) =>
  ChildProcessSpawner.ChildProcessSpawner.pipe(
    Effect.flatMap((spawner) =>
      spawner.spawn(
        ChildProcess.make(command, args, { env, extendEnv: true, stdin: "ignore", forceKillAfter: "2 seconds" })
      )
    ),
    Effect.flatMap((running) => read(running)),
    Effect.scoped,
    Effect.mapError(({ message }) => new LauncherFailed({ command, log: message }))
  )

/** All that a program prints. */
const say = (command: string, args: ReadonlyArray<string>, env: Env = {}) =>
  use(command, args, env, ({ all, exitCode }) =>
    Effect.all({ text: textOf(all), code: exitCode }, { concurrency: "unbounded" })
  )

/**
 * What a program answers, without the warnings that Docker and podman print
 * beside it on standard error, or what it says there when it fails.
 */
const ask = (command: string, ...args: ReadonlyArray<string>) =>
  use(command, args, {}, ({ exitCode, stderr, stdout }) =>
    Effect.map(
      Effect.all([textOf(stdout), textOf(stderr), exitCode], { concurrency: "unbounded" }),
      ([answer, wrong, code]): Answered => ({ code, answer, text: code === 0 ? answer : wrong })
    )
  )

const orRefused = (command: string, said: Effect.Effect<Said, LauncherFailed, Needs>) =>
  Effect.flatMap(said, ({ code, text }) =>
    code === 0 ? Effect.succeed(text) : Effect.fail(new LauncherFailed({ command, log: text }))
  )

const logLines = "40"

// How long ComfyUI may take to end by itself, in seconds.
const patience = "30"

const label = "effect-comfy.on-demand"

// An image's own command, which can be `null`.
const decodeCommand = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.String)))

const decodeTime = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.DateTimeUtcFromString))

// Longer than Docker takes from making a container to starting it.
const startsWithin = Duration.minutes(1)

const shells: ReadonlySet<string> = new Set(["sh", "/bin/sh", "bash", "/bin/bash"])

// A `CMD python main.py --listen` is one line for a shell. What is added has to
// go into that line, since a shell gives what comes after it to nobody.
const inShell = (
  command: ReadonlyArray<string>,
  add: (args: ReadonlyArray<string>) => ReadonlyArray<string>
): ReadonlyArray<string> => {
  const [shell = "", flag, line] = command
  return shells.has(shell) && flag === "-c" && line !== undefined && command.length === 3
    ? [shell, flag, Array.join([line, ...Array.drop(add([line]), 1)], " ")]
    : add(command)
}

const run = (...command: ReadonlyArray<string>) => say("docker", command)
const must = (...command: ReadonlyArray<string>) => orRefused("docker", run(...command))

// By its id: another program may have given its name to a new one by now.
const remove = (id: string) => run("container", "rm", "--volumes", id)

/** ComfyUI in a container that is named after its port, which Docker gives to one. */
export const docker = ({ args, image, options }: Docker, port: number): Engine => {
  const name = `effect-comfy-${port}`
  const container = Effect.gen(function* () {
    const format = `{{.Id}} {{.State.Status}} {{if index .Config.Labels "${label}"}}ours{{end}} {{json .Created}}`
    const { code, text } = yield* ask("docker", "container", "inspect", "--format", format, name)
    if (code !== 0) {
      return Option.none()
    }
    const [id, status = "", mark, created] = String.split(text, " ")
    const now = yield* DateTime.now
    // An older one is left of a program that was ended as it started it.
    const isNew = Option.match(decodeTime(created), {
      onNone: () => true,
      onSome: (at) => Duration.isLessThan(DateTime.distance(at, now), startsWithin)
    })
    const isOurs = mark === "ours"
    return Option.some({ id, status, isOurs, isStarting: isOurs && status === "created" && isNew })
  })
  const settled = Effect.repeat(container, {
    while: (found) => Option.exists(found, ({ isStarting }) => isStarting),
    schedule: Schedule.max([Schedule.spaced("250 millis"), Schedule.during(startsWithin)])
  })

  const start = Effect.fnUntraced(function* (env: Env) {
    // `docker run` puts what is given after the image in place of its own
    // command, so that has to be given again for anything to be added to it.
    const own = yield* orRefused("docker", ask("docker", "image", "inspect", "--format", "{{json .Config.Cmd}}", image))
    const command = Option.getOrElse(
      Option.orElse(args, () => decodeCommand(own)),
      () => []
    )
    const variables = Array.flatMap(Record.toEntries(env), ([variable, value]) => ["--env", `${variable}=${value}`])
    const mount = `${yield* AddOn.folder}:${AddOn.mounted}:ro`
    const after = inShell(command, (given) =>
      AddOn.loading([...given, "--listen", "0.0.0.0", "--port", "8188"], AddOn.mounted)
    )
    // ComfyUI cleans up on SIGINT, and not on Docker's own signal. A shell that
    // starts ComfyUI would ignore it as a container's first process, so that is
    // Docker's own small one.
    const common = ["run", "--detach", "--init", "--stop-signal", "SIGINT", "--name", name, "--label", `${label}=true`]
    const reached = ["--publish", `127.0.0.1:${port}:8188`, "--volume", mount]
    return yield* ask("docker", ...common, ...reached, ...variables, ...options, image, ...after)
  })

  const wait = Effect.fnUntraced(function* (which: string, started: boolean) {
    yield* run("wait", which)
    const { text: log } = yield* run("logs", "--tail", logLines, which)
    return { started, log }
  })

  return {
    logs: `"docker logs ${name}" shows its log`,
    run: Effect.fnUntraced(function* (env) {
      const found = yield* settled
      if (Option.isSome(found)) {
        if (!found.value.isOurs) {
          return yield* new LauncherFailed({
            command: "docker",
            log: `There is a container named ${name} that effect-comfy did not make. Remove or rename it, or use another port.`
          })
        }
        if (found.value.status === "running") {
          return yield* wait(found.value.id, false)
        }
        // Kept until now for its log.
        yield* remove(found.value.id)
      }
      const { answer: id, code, text } = yield* start(env)
      if (code === 0) {
        return yield* wait(id, true)
      }
      // Docker and podman go on differently after this.
      if (String.includes(text, "is already in use by")) {
        return yield* wait(name, false)
      }
      // It was made and could not start, such as for a port in use.
      if (String.isNonEmpty(id)) {
        yield* remove(id)
      }
      return yield* new LauncherFailed({ command: "docker", log: text })
    }),
    stop: Effect.gen(function* () {
      const found = Option.filter(yield* container, ({ isOurs, status }) => isOurs && status === "running")
      if (Option.isSome(found)) {
        yield* must("stop", "-t", patience, found.value.id)
      }
      return Option.isSome(found)
    })
  }
}

// Where a folder has its Python, as ComfyUI's own instructions and `uv` make it.
const environments = [".venv/bin/python", "venv/bin/python"]

// How `start.py` ends when another program had started ComfyUI, or none has.
const notMine = 3

/** ComfyUI in a folder, started by the add-on's `on_demand/start.py`. */
export const folder = ({ args, path: root, python }: Folder, port: number): Engine => {
  const start = Effect.fnUntraced(function* (env: Env, ...command: ReadonlyArray<string>) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const candidates = Array.map(environments, (each) => path.join(root, each))
    const found = Option.isSome(python)
      ? python
      : yield* Effect.findFirst(candidates, (each) => Effect.orElseSucceed(fs.exists(each), () => false))
    const program = Option.getOrElse(found, () => "python3")
    const addOn = yield* AddOn.folder
    return { program, addOn, said: yield* say(program, [path.join(addOn, AddOn.starter), ...command], env) }
  })

  return {
    logs: `Its log is effect-comfy/comfyui/${port}.log in XDG_STATE_HOME, or else in ~/.local/state`,
    run: Effect.fnUntraced(function* (env) {
      const path = yield* Path.Path
      const addOn = yield* AddOn.folder
      const { said } = yield* start(
        env,
        "run",
        `${port}`,
        path.resolve(root),
        ...AddOn.loading(["--listen", "127.0.0.1", "--port", `${port}`, ...args], addOn)
      )
      return { started: said.code !== notMine, log: said.text }
    }),
    stop: Effect.gen(function* () {
      const { program, said } = yield* start({}, "stop", `${port}`)
      if (said.code !== notMine) {
        yield* orRefused(program, Effect.succeed(said))
      }
      return said.code !== notMine
    })
  }
}
