/**
 * Reads the options of layers and calls, and dies with `InvalidOption` for one
 * they cannot take: a wrong option is a mistake in the program, not a failure of
 * a run. (`ComfyConnection` has the error, so it cannot use this module.)
 */
import { Duration, Effect, Formatter, Option } from "effect"
import { InvalidOption } from "../ComfyConnection.ts"

/** Dies: `option` is `input`, but it must be `expected`. */
export const invalid = (option: string, input: unknown, expected: string): Effect.Effect<never> =>
  Effect.die(new InvalidOption({ option, value: Formatter.format(input), expected }))

/**
 * A time that ends: a zero, negative or infinite wait would check back to back,
 * give up at once or wait forever. `alternative` names what else the option takes.
 */
export const positiveDuration = (
  option: string,
  input: Duration.Input,
  alternative = ""
): Effect.Effect<Duration.Duration> =>
  Option.match(
    Option.filter(Duration.fromInput(input), (time) => Duration.isFinite(time) && Duration.isPositive(time)),
    {
      onNone: () => invalid(option, input, `a finite duration longer than zero${alternative}`),
      onSome: (time) => Effect.succeed(time)
    }
  )

/** A whole number of things, one at least. */
export const positiveInteger = (option: string, input: number): Effect.Effect<number> =>
  Number.isSafeInteger(input) && input > 0 ? Effect.succeed(input) : invalid(option, input, "a positive integer")
