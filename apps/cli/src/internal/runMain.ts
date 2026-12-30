/** How the programs of this package run on Node. */
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import { Cause, Console, Effect, type Layer, MutableRef, Predicate, Runtime, Schema } from "effect"
import { CliError, CliOutput } from "effect/cli"
import * as Platform from "./platform.ts"
import { Unusable } from "./unusable.ts"

// Interrupts what it races with once nobody reads what the program writes, as
// after `| head -1`, or when an MCP client is gone: Node tells it with an error
// of the stream, and ends a program that does not listen for it. That is no
// matter to one that has ended by itself. Any other error, such as a full disk,
// fails the program. It listens until the process ends, since Node can tell it
// after the last line.
const outputGone = (hasEnded: MutableRef.MutableRef<boolean>) =>
  Effect.callback<void, Unusable>((resume) => {
    const onError = (given: string, error: NodeJS.ErrnoException) =>
      resume(
        error.code !== "EPIPE"
          ? Effect.fail(new Unusable({ given, reason: error.message }))
          : MutableRef.get(hasEnded)
            ? Effect.void
            : Effect.interrupt
      )
    process.stdout.on("error", (error) => onError("stdout", error))
    process.stderr.on("error", (error) => onError("stderr", error))
  })

const isUnusable = Schema.is(Unusable)

// A command's own runner has printed what the command failed with, and this is how it prints that.
const print = (error: Unusable) =>
  Console.error(
    CliOutput.defaultFormatter().formatError(
      new CliError.UserError({ cause: error, userMessage: error[CliError.userMessage] })
    )
  )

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
    Effect.tapCause((cause) => {
      const error = Cause.squash(cause)
      return Cause.hasInterruptsOnly(cause) || !Runtime.getErrorReported(error)
        ? Effect.void
        : isUnusable(error)
          ? print(error)
          : Effect.logError(cause)
    }),
    Effect.provide(Platform.layer),
    NodeRuntime.runMain({ disableErrorReporting: true })
  )
