/** How the programs of this package run on Node. */
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import { Cause, Effect, type Layer, Predicate, Runtime } from "effect"
import * as Platform from "./platform.ts"

// Interrupts what it races with once nobody reads what the program writes, as
// after `| head -1`, or when an MCP client is gone: Node tells it with an error
// of the stream, and ends a program that does not listen for it. Any other
// error, such as a full disk, fails the program. It listens until the process
// ends, since Node can tell it after the last line.
const outputGone = Effect.callback<never>((resume) => {
  process.stdout.on("error", (error) => resume(notWritten(error)))
  process.stderr.on("error", (error) => resume(notWritten(error)))
})

const notWritten = (error: NodeJS.ErrnoException) => (error.code === "EPIPE" ? Effect.interrupt : Effect.die(error))

// Waits until what the program wrote is out: Node tells what went wrong with it
// only later, when a command that printed one text has already succeeded.
const written = Effect.callback<void>((resume) => {
  process.stdout.write("", (error) => resume(Predicate.isNullish(error) ? Effect.void : notWritten(error)))
})

/**
 * Runs a program until it ends, or until Ctrl-C or the end of whatever reads
 * its output interrupts it. What it fails with goes to stderr, as its logs do:
 * `NodeRuntime.runMain` would log it outside `Platform.layer`, on stdout.
 */
export const runMain = <A, E>(program: Effect.Effect<A, E, Layer.Success<typeof Platform.layer>>): void =>
  Effect.raceFirst(Effect.andThen(program, written), outputGone).pipe(
    Effect.tapCause((cause) =>
      Cause.hasInterruptsOnly(cause) || !Runtime.getErrorReported(Cause.squash(cause))
        ? Effect.void
        : Effect.logError(cause)
    ),
    Effect.provide(Platform.layer),
    NodeRuntime.runMain({ disableErrorReporting: true })
  )
