/**
 * The programs that put a picture on a clipboard, for `comfy draw --copy`: the
 * ones a test says there are, which only note what they were given.
 */
import {
  Array,
  Deferred,
  Effect,
  FileSystem,
  Option,
  PlatformError,
  Predicate,
  Record,
  Ref,
  Sink,
  Stream
} from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

/** A program that ran, and the picture it was given, in a file or on stdin. */
export interface Copy {
  readonly program: string
  readonly png: Uint8Array
  /** Whether it is in a process group of its own, which ends with this process. */
  readonly detached: boolean | undefined
}

/** How a fake clipboard program behaves: exits with a code, or hangs forever. */
export type Outcome = number | "hang"

const handle = (outcome: Outcome, onHang: Effect.Effect<void>) =>
  ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode:
      outcome === "hang" ? Effect.andThen(onHang, Effect.never) : Effect.succeed(ChildProcessSpawner.ExitCode(outcome)),
    exitStatus:
      outcome === "hang"
        ? Effect.andThen(onHang, Effect.never)
        : Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(outcome) }),
    isRunning: Effect.succeed(outcome === "hang"),
    kill: () => Effect.void,
    stdin: Sink.drain,
    stdout: Stream.empty,
    stderr: Stream.empty,
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
    unref: Effect.succeed(Effect.void)
  })

/** A machine that has these programs, by the code each exits with (or `"hang"`). */
export const make = Effect.fnUntraced(function* (programs: Readonly<Record<string, Outcome>>) {
  const fs = yield* FileSystem.FileSystem
  const copies = yield* Ref.make<ReadonlyArray<Copy>>([])
  const hung = yield* Deferred.make<void>()
  const spawner = ChildProcessSpawner.make(
    Effect.fnUntraced(function* (command) {
      if (!ChildProcess.isStandardCommand(command)) {
        return yield* Effect.die("comfy draw pipes no programs")
      }
      const outcome = Record.get(programs, command.command)
      if (Option.isNone(outcome)) {
        return yield* PlatformError.systemError({
          _tag: "NotFound",
          module: "ChildProcess",
          method: "spawn",
          pathOrDescriptor: command.command
        })
      }
      const { detached, stdin } = command.options
      const file = Option.getOrThrow(Array.last(command.args))
      const png = Stream.isStream(stdin)
        ? yield* Stream.mkUint8Array(stdin)
        : yield* fs.readFile(Predicate.isString(file) ? file : "")
      yield* Ref.update(copies, (all) => [...all, { program: command.command, png, detached }])
      return handle(outcome.value, Effect.asVoid(Deferred.succeed(hung, undefined)))
    })
  )
  return { copies: Ref.get(copies), hung: Deferred.await(hung), spawner }
})
