/** How the programs of this package run on Node. */
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import { Cause, Effect, type Layer, MutableRef, Predicate, Runtime } from "effect"
import * as Platform from "./platform.ts"

// Interrupts what it races with once nobody reads what the program writes, as
// after `| head -1`, or when an MCP client is gone: Node tells it with an error
// of the stream, and ends a program that does not listen for it. That is no
// matter to one that has ended by itself. Any other error, such as a full disk,
// fails the program. It listens until the process ends, since Node can tell it
// after the last line.
const outputGone = (hasEnded: MutableRef.MutableRef<boolean>) =>
  Effect.callback<void>((resume) => {
    const onError = (error: NodeJS.ErrnoException) =>
      resume(error.code !== "EPIPE" ? Effect.die(error) : MutableRef.get(hasEnded) ? Effect.void : Effect.interrupt)
    process.stdout.on("error", (error) => onError(error))
    process.stderr.on("error", (error) => onError(error))
  })

// Waits until what the program wrote is out. When it can't be written, Node
// tells `outputGone`, which may be after a command that printed one text.
const written = Effect.callback<void>((resume) => {
  process.stdout.write("", (error) => {
    if (Predicate.isNullish(error)) {
      resume(Effect.void)
    }
  })
})

/**
 * Runs a program until it ends, or until Ctrl-C or the end of whatever reads
 * its output interrupts it. What it fails with goes to stderr, as its logs do:
 * `NodeRuntime.runMain` would log it outside `Platform.layer`, on stdout.
 */
export const runMain = <A, E>(program: Effect.Effect<A, E, Layer.Success<typeof Platform.layer>>): void =>
  Effect.suspend(() => {
    const hasEnded = MutableRef.make(false)
    const whole = Effect.tap(program, () => Effect.sync(() => MutableRef.set(hasEnded, true)))
    return Effect.raceFirst(Effect.andThen(whole, written), outputGone(hasEnded))
  }).pipe(
    Effect.tapCause((cause) =>
      Cause.hasInterruptsOnly(cause) || !Runtime.getErrorReported(Cause.squash(cause))
        ? Effect.void
        : Effect.logError(cause)
    ),
    Effect.provide(Platform.layer),
    NodeRuntime.runMain({ disableErrorReporting: true })
  )
