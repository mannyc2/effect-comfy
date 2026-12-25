/**
 * What `@effect/vitest` is for a file of tests that runs in the page: its tests
 * run one after the other, and each says how it went at the line it starts on.
 */
import { Array, Cause, Clock, Console, Effect, Equal, Exit, Formatter, type Scope, String } from "effect"
import { lineMark, readTextMark } from "./forPage.ts"

type Body = () => Effect.Effect<unknown, unknown, Scope.Scope>

/** The `it` of one file, and all its tests as a program. */
export const suite = () => {
  let tests: ReadonlyArray<{ readonly name: string; readonly body: Body }> = []
  const effect = (name: string, body: Body): void => {
    tests = [...tests, { name, body }]
  }
  const main = Effect.suspend(() =>
    Effect.forEach(
      tests,
      ({ body, name: marked }) =>
        Effect.gen(function* () {
          const [line, name] = readTextMark(marked)
          const start = yield* Clock.currentTimeMillis
          // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- it is up to a test what it fails with
          const exit = yield* Effect.exit(Effect.scoped(body()))
          const took = Math.round((yield* Clock.currentTimeMillis) - start)
          yield* Exit.match(exit, {
            onSuccess: () => Console.log({ [lineMark]: line }, `\u{2713} ${name} ${took} ms`),
            onFailure: (cause) => Console.error({ [lineMark]: line }, `\u{2717} ${name}: ${messageOf(cause)}`)
          })
        }),
      { discard: true }
    )
  )
  return { it: { effect, live: effect }, main }
}

const messageOf = (cause: Cause.Cause<unknown>): string => {
  const [error] = Cause.prettyErrors(cause)
  return error === undefined ? "" : Array.join(Array.take(String.split(error.message, "\n"), 1), "")
}

const written = (value: unknown): string => Formatter.format(value)

/** Of `assert`, what the programs here use. */
export const assert = {
  strictEqual: (actual: unknown, expected: unknown): void => assert.deepStrictEqual(actual, expected),
  deepStrictEqual: (actual: unknown, expected: unknown): void => {
    if (!Equal.equals(actual, expected)) {
      // oxlint-disable-next-line effect/noThrowStatement, effect/noNewError -- an assertion throws, as vitest's do
      throw new Error(`expected ${written(actual)} to equal ${written(expected)}`)
    }
  },
  isTrue: (actual: unknown): void => assert.deepStrictEqual(actual, true)
}
