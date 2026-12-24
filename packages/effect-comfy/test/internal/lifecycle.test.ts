/**
 * The waits behind `ComfyLifecycle` and `PoolLifecycle`, over checks made by
 * hand that answer at once, so the test clock alone decides when each runs.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Clock, Duration, Effect, Exit, Fiber, Option, Ref, Result, Schema, Stream } from "effect"
import { TestClock } from "effect/testing"
import { ComfyConnection, ComfyError, ComfySchema } from "../../src/index.ts"
import { readySettings, untilEmpty, untilReady } from "../../src/internal/lifecycle.ts"

class Failed extends Schema.TaggedError<Failed, { readonly brand: unique symbol }>()("Failed", {}) {}

const unreachable = new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })

type Check = Effect.Effect<(nodeClass: string) => boolean, ComfyError.ComfyRequestError | Failed>

// An answer with the node classes `classes`.
const has = (classes: ReadonlyArray<string>): Check => Effect.succeed((nodeClass) => Array.contains(classes, nodeClass))

const refused: Check = Effect.fail(unreachable)

// A check that answers as `answers` say in turn, the last one ever after, and counts how often it ran.
const checks = Effect.fnUntraced(function* (answers: Array.NonEmptyReadonlyArray<Check>) {
  const count = yield* Ref.make(0)
  const check = Effect.flatMap(
    Ref.getAndUpdate(count, (n) => n + 1),
    (n) => Option.getOrElse(Array.get(answers, n), () => Array.lastNonEmpty(answers))
  )
  return { check, count: Ref.get(count) }
})

const settings = {
  timeout: Duration.seconds(10),
  interval: Duration.seconds(1),
  nodeClasses: ["KSampler", "SaveImage"]
}

const entry = (id: string, queueNumber: number) => ({ promptId: ComfySchema.PromptId.make(id), queueNumber })
const busy: ComfySchema.Queue = { running: [entry("a", 1)], pending: [entry("b", 2), entry("c", 3)] }
const running: ComfySchema.Queue = { running: [entry("a", 1)], pending: [] }
const empty: ComfySchema.Queue = { running: [], pending: [] }

describe("untilReady", () => {
  it.effect("checks at once, then every interval, until an answer has every node class it needs", () =>
    Effect.gen(function* () {
      const { check, count } = yield* checks([refused, has(["KSampler"]), has(["KSampler", "SaveImage", "Waits"])])
      const ready = yield* Effect.forkChild(untilReady(check, settings, (last) => last))
      yield* TestClock.adjust("1 second")
      assert.strictEqual(yield* count, 2)
      yield* TestClock.adjust("1 second")
      yield* Fiber.join(ready)
      assert.strictEqual(yield* count, 3)
    })
  )

  it.effect("gives up when time runs out, with the error of the last check nothing answered", () =>
    Effect.gen(function* () {
      const { check, count } = yield* checks([has(["KSampler"]), refused])
      const ready = yield* Effect.forkChild(Effect.flip(untilReady(check, settings, (last) => last)))
      yield* TestClock.adjust("10 seconds")
      assert.deepStrictEqual(yield* Fiber.join(ready), { lastError: Option.some(unreachable), missingNodeClasses: [] })
      // At 0, 1, ..., 9 seconds: the check due at 10 would end after the deadline.
      assert.strictEqual(yield* count, 10)
    })
  )

  it.effect("gives up when time runs out, with the node classes the last answer lacked", () =>
    Effect.gen(function* () {
      const { check } = yield* checks([refused, has(["KSampler"])])
      const ready = yield* Effect.forkChild(Effect.flip(untilReady(check, settings, (last) => last)))
      yield* TestClock.adjust("10 seconds")
      assert.deepStrictEqual(yield* Fiber.join(ready), { lastError: Option.none(), missingNodeClasses: ["SaveImage"] })
    })
  )

  it.effect("goes on checking when the system clock is set forward", () =>
    Effect.gen(function* () {
      const { check, count } = yield* checks([refused, refused, has(["KSampler", "SaveImage"])])
      const clock = yield* Clock.Clock
      let ahead = 0
      const wallMillis = () => clock.currentTimeMillisUnsafe() + ahead
      const setForward = Clock.Clock.of({
        currentTimeMillisUnsafe: () => wallMillis(),
        currentTimeMillis: Effect.sync(() => wallMillis()),
        currentTimeNanosUnsafe: () => BigInt(wallMillis()) * 1_000_000n,
        currentTimeNanos: Effect.sync(() => BigInt(wallMillis()) * 1_000_000n),
        monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
        monotonicTimeNanos: clock.monotonicTimeNanos,
        sleep: (duration) => clock.sleep(duration)
      })
      const ready = yield* Effect.forkChild(
        untilReady(check, settings, (last) => last).pipe(Effect.provideService(Clock.Clock, setForward))
      )
      yield* TestClock.adjust("500 millis")
      ahead = 3_600_000
      yield* TestClock.adjust("500 millis")
      yield* TestClock.adjust("1 second")
      yield* Fiber.join(ready)
      assert.strictEqual(yield* count, 3)
    })
  )

  it.effect("stops a check that has not ended by the deadline", () =>
    Effect.gen(function* () {
      const ready = yield* Effect.forkChild(Effect.flip(untilReady(Effect.never, settings, (last) => last)))
      yield* TestClock.adjust("10 seconds")
      assert.deepStrictEqual(yield* Fiber.join(ready), { lastError: Option.none(), missingNodeClasses: [] })
    })
  )

  it.effect("ends at once on an error other than ComfyUI not answering", () =>
    Effect.gen(function* () {
      const { check, count } = yield* checks([Effect.fail(new Failed())])
      const exit = yield* Effect.exit(untilReady(check, settings, (last) => last))
      assert.deepStrictEqual(exit, Exit.fail(new Failed()))
      assert.strictEqual(yield* count, 1)
    })
  )
})

describe("readySettings", () => {
  it.effect("dies with InvalidOption for a timeout or interval that is not a finite duration longer than zero", () =>
    Effect.gen(function* () {
      for (const [option, value] of [
        ["timeout", 0],
        ["timeout", Number.POSITIVE_INFINITY],
        ["interval", -1]
      ] as const) {
        const exit = yield* Effect.exit(readySettings({ [option]: value }))
        const defect = Result.getOrUndefined(Exit.findDefect(exit))
        assert.instanceOf(defect, ComfyConnection.InvalidOption)
        assert.strictEqual(defect.option, option)
      }
      assert.deepStrictEqual(yield* readySettings(undefined), {
        timeout: Duration.minutes(5),
        interval: Duration.seconds(1),
        nodeClasses: []
      })
    })
  )
})

describe("untilEmpty", () => {
  it.effect("reads the queue until nothing runs or waits, keeping the last one read", () =>
    Effect.gen(function* () {
      const seen = yield* Ref.make(Option.none<ComfySchema.Queue>())
      yield* untilEmpty(Stream.make(busy, running, empty, running), seen)
      assert.deepStrictEqual(yield* Ref.get(seen), Option.some(empty))
    })
  )

  it.effect("dies when the queue's stream ends with the queue not empty", () =>
    Effect.gen(function* () {
      const seen = yield* Ref.make(Option.none<ComfySchema.Queue>())
      const exit = yield* Effect.exit(untilEmpty(Stream.make(busy, running), seen))
      assert.isTrue(Exit.hasDies(exit))
      assert.deepStrictEqual(yield* Ref.get(seen), Option.some(running))
    })
  )
})
