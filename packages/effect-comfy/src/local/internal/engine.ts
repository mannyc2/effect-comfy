/**
 * The two ways to run a ComfyUI that goes on after the program that started it:
 * a Docker container, and a folder with ComfyUI in it.
 */
import { Array, Effect, FileSystem, Option, Path, Record, Schedule, Schema, Stream, String } from "effect"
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
  /** Stops ComfyUI as Ctrl-C does, and waits until it has. Does nothing when there is none. */
  readonly stop: Effect.Effect<void, LauncherFailed, Needs>
  /** Tells a person where its log is. */
  readonly logs: string
}

interface Said {
  readonly code: number
  readonly text: string
}

const say = Effect.fnUntraced(
  function* (command: string, args: ReadonlyArray<string>, env: Env = {}) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const running = yield* spawner.spawn(
      ChildProcess.make(command, args, { env, extendEnv: true, stdin: "ignore", forceKillAfter: "2 seconds" })
    )
    const [text, code] = yield* Effect.all([Stream.mkString(Stream.decodeText(running.all)), running.exitCode], {
      concurrency: 2
    })
    return { code, text: String.trim(text) }
  },
  Effect.scoped,
  (effect, command) => Effect.mapError(effect, ({ message }) => new LauncherFailed({ command, log: message }))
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

/** ComfyUI in a container that is named after its port, which Docker gives to one. */
export const docker = ({ args, image, options }: Docker, port: number): Engine => {
  const name = `effect-comfy-${port}`
  // "created" is one that somebody is starting now, or that could not start.
  const state = Effect.map(
    run("container", "inspect", "--format", `{{.State.Status}} {{index .Config.Labels "${label}"}}`, name),
    ({ code, text }) => (code === 0 ? Option.some(text) : Option.none())
  )
  const settled = Effect.repeat(state, {
    while: (found) => Option.exists(found, (text) => String.startsWith(text, "created")),
    schedule: Schedule.max([Schedule.spaced("250 millis"), Schedule.during("10 seconds")])
  })

  const start = Effect.fnUntraced(function* (env: Env) {
    // `docker run` puts what is given after the image in place of its own
    // command, so that has to be given again for anything to be added to it.
    const own = yield* must("image", "inspect", "--format", "{{json .Config.Cmd}}", image)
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
    return yield* run(...common, ...reached, ...variables, ...options, image, ...after)
  })

  const wait = Effect.fnUntraced(function* (started: boolean) {
    yield* run("wait", name)
    const { text: log } = yield* run("logs", "--tail", logLines, name)
    return { started, log }
  })

  return {
    logs: `"docker logs ${name}" shows its log`,
    run: Effect.fnUntraced(function* (env) {
      const found = yield* settled
      if (Option.isSome(found)) {
        if (!String.endsWith(found.value, " true")) {
          return yield* new LauncherFailed({
            command: "docker",
            log: `There is a container named ${name} that effect-comfy did not make. Remove or rename it, or use another port.`
          })
        }
        if (String.startsWith(found.value, "running")) {
          return yield* wait(false)
        }
        // Kept until now for its log.
        yield* run("container", "rm", "--volumes", name)
      }
      const { code, text } = yield* start(env)
      if (code === 0) {
        return yield* wait(true)
      }
      if (String.includes(text, "is already in use by container")) {
        return yield* wait(false)
      }
      // What is left of one that could not start, such as for a port in use.
      yield* run("container", "rm", "--volumes", name)
      return yield* new LauncherFailed({ command: "docker", log: text })
    }),
    stop: Effect.gen(function* () {
      if (Option.exists(yield* state, (text) => text === "running true")) {
        yield* must("stop", "-t", patience, name)
      }
    })
  }
}

// Where a folder has its Python, as ComfyUI's own instructions and `uv` make it.
const environments = [".venv/bin/python", "venv/bin/python"]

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
      return { started: said.code !== 3, log: said.text }
    }),
    stop: Effect.gen(function* () {
      const { program, said } = yield* start({}, "stop", `${port}`)
      yield* orRefused(program, Effect.succeed(said))
    })
  }
}
