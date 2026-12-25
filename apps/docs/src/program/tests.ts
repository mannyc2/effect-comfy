/**
 * What `@effect/vitest` is for a file of tests that runs in the page: its tests
 * run one after the other, and each says how it went at the line it starts on.
 */
import { Array, Cause, Clock, Console, Effect, Equal, Exit, Formatter, Layer, Schema, type Scope, String } from "effect"
import { TestClock, TestConsole } from "effect/testing"
import { lineMark, readTextMark } from "./forPage.ts"

/** Some tests did not pass, which ends vitest with a failure too. */
export class TestsFailed extends Schema.TaggedError<TestsFailed, { readonly brand: unique symbol }>()("TestsFailed", {
  failed: Schema.Int,
  all: Schema.Int
}) {
  override get message(): string {
    return `${this.failed} of ${this.all} tests failed`
  }
}

type Body = () => Effect.Effect<unknown, unknown, Scope.Scope>

/** What `it.effect` gives a test: a clock that stands still until the test moves it, and a console that keeps quiet. */
const TestEnv = Layer.mergeAll(TestConsole.layer, TestClock.layer())

/** The `it` of one file, and all its tests as a program. */
export const suite = () => {
  let tests: ReadonlyArray<{ readonly name: string; readonly body: Body }> = []
  const live = (name: string, body: Body): void => {
    tests = [...tests, { name, body }]
  }
  const effect = (name: string, body: Body): void =>
    // oxlint-disable-next-line effecttsgo/strict-effect-provide, effecttsgo/any-unknown-in-error-context -- each test has a clock of its own, and it is up to it what it fails with
    live(name, () => Effect.provide(Effect.suspend(body), TestEnv))
  const main = Effect.gen(function* () {
    const exits = yield* Effect.forEach(tests, ({ body, name: marked }) =>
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
        return exit
      })
    )
    const failed = Array.countBy(exits, (exit) => Exit.isFailure(exit))
    yield* failed > 0 ? new TestsFailed({ failed, all: exits.length }) : Effect.void
  })
  return { it: { effect, live }, main }
}

const messageOf = (cause: Cause.Cause<unknown>): string => {
  const [error] = Cause.prettyErrors(cause)
  return error === undefined ? "" : Array.join(Array.take(String.split(error.message, "\n"), 1), "")
}

const written = (value: unknown): string => Formatter.format(value)

const wrong = (message: string): never => {
  // oxlint-disable-next-line effect/noThrowStatement, effect/noNewError -- an assertion throws, as vitest's do
  throw new Error(message)
}

/** Of `assert`, what the programs here use. */
export const assert = {
  strictEqual: (actual: unknown, expected: unknown): void => assert.deepStrictEqual(actual, expected),
  deepStrictEqual: (actual: unknown, expected: unknown): void => {
    if (!Equal.equals(actual, expected)) {
      wrong(`expected ${written(actual)} to equal ${written(expected)}`)
    }
  },
  instanceOf: (actual: unknown, expected: abstract new (...args: never) => unknown): void => {
    if (!(actual instanceof expected)) {
      wrong(`expected ${written(actual)} to be an instance of ${expected.name}`)
    }
  },
  lengthOf: (actual: ArrayLike<unknown>, expected: number): void => assert.deepStrictEqual(actual.length, expected),
  isTrue: (actual: unknown): void => assert.deepStrictEqual(actual, true)
}
