/**
 * What goes in and out of a program that another one starts: `node postcards.ts`,
 * spoken to over its standard input and output, as an MCP client does with a server.
 * The page starts all of its programs itself, so starting one is to be connected to it.
 */
import { Array, type Cause, Deferred, Effect, Exit, Option, Queue, Sink, Stdio, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

export interface Pipe {
  /** What the one that is started has for a terminal. */
  readonly stdio: Stdio.Stdio
  /** Tells whoever started it how it ended. */
  readonly end: (exit: Exit.Exit<unknown, unknown>) => Effect.Effect<void>
  /** The other end of it. */
  readonly handle: ChildProcessSpawner.ChildProcessHandle
}

const encoder = new TextEncoder()
const { ExitCode, ProcessId } = ChildProcessSpawner

export const make = Effect.fnUntraced(function* (args: ReadonlyArray<string>) {
  const input = yield* Queue.unbounded<Uint8Array, Cause.Done>()
  const output = yield* Queue.unbounded<Uint8Array, Cause.Done>()
  const ended = yield* Deferred.make<ChildProcessSpawner.ExitCode>()
  const over = (code: number) =>
    Effect.andThen(Queue.end(output), Deferred.succeed(ended, ExitCode(code))).pipe(Effect.asVoid)
  const pipe: Pipe = {
    stdio: Stdio.make({
      args: Effect.succeed(args),
      stdin: Stream.fromQueue(input),
      stdout: () =>
        Sink.forEach((each: string | Uint8Array) =>
          Queue.offer(output, typeof each === "string" ? encoder.encode(each) : each)
        ),
      stderr: () => Sink.drain
    }),
    end: (exit) => over(Exit.isSuccess(exit) ? 0 : 1),
    handle: ChildProcessSpawner.makeHandle({
      pid: ProcessId(1),
      exitCode: Deferred.await(ended),
      exitStatus: Effect.map(Deferred.await(ended), (code) => ({ _tag: "Exited", code })),
      isRunning: Effect.map(Deferred.isDone(ended), (isDone) => !isDone),
      kill: () => over(143),
      stdin: Sink.ensuring(
        Sink.forEach((each: Uint8Array) => Queue.offer(input, each)),
        Queue.end(input)
      ),
      stdout: Stream.fromQueue(output),
      stderr: Stream.empty,
      all: Stream.fromQueue(output),
      getInputFd: () => Sink.drain,
      getOutputFd: () => Stream.empty,
      unref: Effect.succeed(Effect.void)
    })
  }
  return pipe
})

/** Whether a command is to run a file of this name, as `node postcards.ts` does. */
export const runs = (command: ChildProcess.Command, file: string): boolean =>
  ChildProcess.isStandardCommand(command) &&
  Option.contains(
    Option.map(Array.last(command.args), (word) => `${word}`),
    file
  )
