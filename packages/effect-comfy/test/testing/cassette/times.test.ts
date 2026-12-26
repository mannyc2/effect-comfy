/** When a replayed call gives what it gives, and that a recording of it holds the same call, times included. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Cause, Clock, Effect, Fiber, Layer, Predicate, Queue, Stream } from "effect"
import { TestClock } from "effect/testing"
import { ComfyClient } from "../../../src/index.ts"
import { Cassette } from "../../../src/testing/index.ts"
import {
  answered,
  call,
  ended,
  failed,
  listModels,
  noFolder,
  recorded,
  recordedCalls,
  stopped,
  within
} from "./calls.ts"

type Heard = readonly [second: number, what: unknown]

// What a program hears of a stream, and when: its elements, then how it ended.
const timeline = <E, R>(stream: Stream.Stream<unknown, E, R>) =>
  stream.pipe(
    Stream.concat(Stream.succeed("the end")),
    Stream.catchCause((cause) => {
      const error = Cause.squash(cause)
      return Stream.succeed(Predicate.isError(error) ? error.message : error)
    }),
    Stream.mapEffect((what) => Effect.map(Clock.currentTimeMillis, (now): Heard => [now / 1000, what])),
    Stream.toQueue({ capacity: "unbounded" })
  )

const line = (text: string) => ({ time: "2026-01-01T00:00:00", text })
const logs = (texts: ReadonlyArray<readonly [text: string, at: number]>, end: Cassette.End): Cassette.Call => ({
  procedure: "SubscribeLogs",
  payload: {},
  elements: Array.map(texts, ([text, at]) => ({ value: line(text), at })),
  end
})

const models = Stream.fromEffect(call((comfy) => comfy("ListModels", { folder: "nope" })))
const followed = Stream.unwrap(Effect.map(ComfyClient.ComfyClient, (comfy) => comfy("SubscribeLogs", {})))

const cases: ReadonlyArray<
  readonly [
    what: string,
    recorded: Cassette.Call,
    asked: Stream.Stream<unknown, Error, ComfyClient.ComfyClient>,
    heard: ReadonlyArray<Heard>
  ]
> = [
  [
    "a value",
    listModels("nope", answered(["a.safetensors"], 5000)),
    models,
    [
      [5, ["a.safetensors"]],
      [5, "the end"]
    ]
  ],
  [
    "nothing",
    { procedure: "ClearQueue", end: answered(null, 1000) },
    Stream.fromEffect(call((comfy) => comfy("ClearQueue"))),
    [
      [1, undefined],
      [1, "the end"]
    ]
  ],
  [
    "a discarded answer",
    listModels("nope", ended(2000)),
    Stream.fromEffect(call((comfy) => comfy("ListModels", { folder: "nope" }, { discard: true }))),
    [
      [2, undefined],
      [2, "the end"]
    ]
  ],
  ["an error", listModels("nope", failed(noFolder, 2000)), models, [[2, noFolder.reason.message]]],
  [
    "a defect",
    listModels("nope", Cassette.End.cases.Died.make({ defect: { name: "Error", message: "boom" }, at: 3000 })),
    models,
    [[3, "boom"]]
  ],
  ["a call that never ended", listModels("nope", stopped), models, []],
  [
    "a stream",
    logs(
      [
        ["a", 1000],
        ["b", 1000],
        ["c", 3000]
      ],
      ended(4000)
    ),
    followed,
    [
      [1, line("a")],
      [1, line("b")],
      [3, line("c")],
      [4, "the end"]
    ]
  ],
  [
    "a stream that fails",
    logs([["a", 1000]], failed(noFolder, 2000)),
    followed,
    [
      [1, line("a")],
      [2, noFolder.reason.message]
    ]
  ],
  ["a stream that never ended", logs([["a", 1000]], stopped), followed, [[1, line("a")]]]
]

describe("With the recorded times, a replay gives", () => {
  it.effect.each(cases)("%s, and a recording of it is the same", ([, played, asked, heard]) =>
    within(
      Effect.gen(function* () {
        const during = yield* Effect.scoped(
          Effect.gen(function* () {
            const events = yield* timeline(asked)
            yield* TestClock.adjust("1 hour")
            assert.deepStrictEqual<ReadonlyArray<Heard>>(yield* Queue.clear(events), heard)
            return yield* recordedCalls
          })
        )
        assert.deepStrictEqual(during, [played])
        // The scope stopped the calls that had not ended.
        assert.deepStrictEqual(yield* recordedCalls, [played])
      }),
      Cassette.layerRecord.pipe(Layer.provide(Cassette.layerReplay({ calls: [played] })))
    ).pipe(Effect.provideService(Cassette.RecordedDelays, true))
  )
})

describe("Without them, a replay gives at once", () => {
  it.effect.each(cases)("%s", ([, played, asked, heard]) =>
    within(
      Effect.gen(function* () {
        const events = yield* timeline(asked)
        yield* TestClock.adjust("1 hour")
        assert.deepStrictEqual<ReadonlyArray<Heard>>(
          yield* Queue.clear(events),
          Array.map(heard, ([, what]) => [0, what])
        )
      }),
      Cassette.layerReplay({ calls: [played] })
    )
  )
})

it.effect("a recording measures the time that passed, though the computer's clock is set back meanwhile", () =>
  Effect.gen(function* () {
    // It was set back before the call too, so it says another time than the one that has passed.
    yield* TestClock.adjust("1 second")
    yield* TestClock.setTime(0)
    const recording = yield* Effect.forkChild(
      recorded(Stream.runDrain(models), Cassette.layerReplay({ calls: [listModels("nope", answered([], 5000))] })).pipe(
        Effect.provideService(Cassette.RecordedDelays, true)
      )
    )
    yield* TestClock.adjust("3 seconds")
    yield* TestClock.setTime(0)
    yield* TestClock.adjust("5 seconds")
    const [, calls] = yield* Fiber.join(recording)
    assert.deepStrictEqual(calls, [listModels("nope", answered([], 8000))])
  })
)
