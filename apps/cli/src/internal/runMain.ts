/** How the programs of this package run on Node. */
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import { Cause, Effect, type Layer, Runtime } from "effect"
import * as Platform from "./platform.ts"

// Interrupts what it races with once nobody reads what the program writes, as
// after `| head -1`, or when an MCP client is gone: Node tells it with an error
// of the stream, and ends a program that does not listen for it. Any other
// error, such as a full disk, fails the program. It listens until the process
// ends, since Node can tell it after the last line.
const outputGone = Effect.callback<never>((resume) => {
  const onError = (error: NodeJS.ErrnoException) =>
    resume(error.code === "EPIPE" ? Effect.interrupt : Effect.die(error))
  process.stdout.on("error", (error) => onError(error))
  process.stderr.on("error", (error) => onError(error))
})

/**
 * Runs a program until it ends, or until Ctrl-C or the end of whatever reads
 * its output interrupts it. What it fails with goes to stderr, as its logs do:
 * `NodeRuntime.runMain` would log it outside `Platform.layer`, on stdout.
 */
export const runMain = <A, E>(program: Effect.Effect<A, E, Layer.Success<typeof Platform.layer>>): void =>
  Effect.raceFirst(program, outputGone).pipe(
    Effect.tapCause((cause) =>
      Cause.hasInterruptsOnly(cause) || !Runtime.getErrorReported(Cause.squash(cause))
        ? Effect.void
        : Effect.logError(cause)
    ),
    Effect.provide(Platform.layer),
    NodeRuntime.runMain({ disableErrorReporting: true })
  )
