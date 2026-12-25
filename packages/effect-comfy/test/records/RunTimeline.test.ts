/** The timeline of a run, as Perfetto is given it. */
import { assert, layer } from "@effect/vitest"
import { Array, DateTime, Effect, Layer, Option, Order, Record, Schema } from "effect"
import { RunTimeline } from "../../src/records/index.ts"
import { allRan, at, runOf } from "./runs.ts"

const slicesOf = ({ traceEvents }: RunTimeline.Trace) =>
  Array.map(
    Array.filter(traceEvents, ({ ph }) => ph === "X"),
    ({ dur = 0, name, tid, ts = 0 }) => ({ name, tid, start: ts / 1000, end: (ts + dur) / 1000 })
  )

layer(Layer.empty)("the timeline of a run", (it) => {
  it.effect("has a slice for each part of the run and each turn of a node", () =>
    Effect.gen(function* () {
      const trace = RunTimeline.trace(runOf(10, allRan), at)
      assert.deepStrictEqual(
        Array.map(slicesOf(trace), ({ end, name, start }) => [name, start, end]),
        [
          ["before the queue", 0, 200],
          ["in the queue", 200, 1_000],
          ["running", 1_000, 15_000],
          ["CheckpointLoaderSimple (4)", 1_000, 5_000],
          ["LoadImage (1)", 5_000, 5_100],
          ["CLIPTextEncode (6)", 5_100, 5_600],
          ["KSampler (3)", 5_600, 14_600],
          ["VAEDecode (8)", 14_600, 15_000]
        ]
      )
      // What Perfetto reads is plain JSON.
      const text = yield* Schema.encodeEffect(Schema.fromJsonString(RunTimeline.Trace))(trace)
      assert.notInclude(text, "null")
    })
  )

  it.effect("puts nodes that ran at the same time on tracks of their own", () =>
    Effect.sync(() => {
      const turns = [
        { node: "1", start: 1_000, end: 5_000 },
        { node: "4", start: 2_000, end: 3_000 },
        { node: "6", start: 2_500, end: 6_000 },
        { node: "3", start: 3_000, end: 4_000 },
        { node: "8", start: 5_000, end: 7_000 }
      ]
      const slices = slicesOf(RunTimeline.trace(runOf(10, {}, { turns, ended: 7_000 }), at))
      for (const track of Record.values(Array.groupBy(slices, ({ tid }) => `${tid}`))) {
        const sorted = Array.sortWith(track, ({ start }) => start, Order.Number)
        for (const [one, next] of Array.zip(sorted, Array.drop(sorted, 1))) {
          assert.isAtMost(one.end, next.start)
        }
      }
      assert.lengthOf(Array.dedupe(Array.map(slices, ({ tid }) => tid)), 4)
    })
  )

  it.effect("shows how far a run got that nobody follows any more", () =>
    Effect.sync(() => {
      const record = runOf(
        10,
        {},
        {
          ended: undefined,
          outcome: undefined,
          writtenAt: DateTime.add(at, { seconds: 10 }),
          nodes: { "3": { ms: 0, turns: 1, since: 2_000 } }
        }
      )
      const trace = RunTimeline.trace(record, DateTime.add(at, { hours: 1 }))
      assert.deepStrictEqual(
        Option.map(Array.last(slicesOf(trace)), ({ end, name, start }) => [name, start, end]),
        Option.some(["KSampler (3), not finished", 2_000, 10_000])
      )
      assert.strictEqual(trace.otherData.status, "lost")
    })
  )
})
