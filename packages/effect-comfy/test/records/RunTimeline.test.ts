/** The timeline of a run, as Perfetto is given it. */
import { assert, describe, it } from "@effect/vitest"
import { Array, DateTime, Effect, Schema } from "effect"
import { type RunRecord, RunTimeline } from "../../src/records/index.ts"
import { allRan, at, failed, runOf } from "./runs.ts"

const trace = (more: Partial<RunRecord.RunRecord>, now = at) => RunTimeline.trace(runOf(10, {}, more), now)

const eventsOf = ({ traceEvents }: RunTimeline.Trace, ph: RunTimeline.TraceEvent["ph"]) =>
  Array.filter(traceEvents, (event) => event.ph === ph)

// In milliseconds, as the record has them.
const slicesOf = (of: RunTimeline.Trace) =>
  Array.map(eventsOf(of, "X"), ({ dur = 0, name, tid, ts = 0 }) => [tid, name, ts / 1_000, (ts + dur) / 1_000] as const)

const runTrack = 1
const nodesOf = (of: RunTimeline.Trace) => Array.filter(slicesOf(of), ([track]) => track !== runTrack)
const partsOf = (of: RunTimeline.Trace) =>
  Array.map(
    Array.filter(slicesOf(of), ([track]) => track === runTrack),
    ([, ...part]) => part
  )

const argsOf = (of: RunTimeline.Trace) =>
  Array.map(
    Array.filter(eventsOf(of, "X"), ({ tid }) => tid !== runTrack),
    ({ args }) => args
  )

const momentsOf = (of: RunTimeline.Trace) =>
  Array.map(eventsOf(of, "i"), ({ args = {}, name, tid, ts = 0 }) => [name, tid, ts / 1_000, args.nodes])

const unfinished = { ended: undefined, outcome: undefined }

describe("the timeline of a run", () => {
  it("has a slice for each part of the run and each turn of a node", () => {
    assert.deepStrictEqual(slicesOf(RunTimeline.trace(runOf(10, allRan), at)), [
      [1, "before the queue", 0, 200],
      [1, "in the queue", 200, 1_000],
      [1, "running", 1_000, 15_000],
      [2, "CheckpointLoaderSimple (4)", 1_000, 5_000],
      [2, "LoadImage (1)", 5_000, 5_100],
      [2, "CLIPTextEncode (6)", 5_100, 5_600],
      [2, "KSampler (3)", 5_600, 14_600],
      [2, "VAEDecode (8)", 14_600, 15_000]
    ])
  })

  it.each<readonly [name: string, more: Partial<RunRecord.RunRecord>, parts: ReadonlyArray<ReadonlyArray<unknown>>]>([
    ["was refused", { queued: undefined, running: undefined, ended: 300 }, [["before the queue", 0, 300]]],
    [
      "waits in the queue",
      { ...unfinished, running: undefined },
      [
        ["before the queue", 0, 200],
        ["in the queue", 200, 5_000]
      ]
    ],
    [
      "someone else had queued",
      { queued: undefined, ended: 4_000 },
      [
        ["before the queue", 0, 1_000],
        ["running", 1_000, 4_000]
      ]
    ]
  ])("has only the parts that it got to, for one that %s", (_, more, parts) => {
    assert.deepStrictEqual(partsOf(trace(more, DateTime.add(at, { seconds: 5 }))), parts)
  })

  it("puts nodes that ran at the same time on tracks of their own", () => {
    const turns = [
      { node: "8", start: 5_000, end: 7_000 },
      { node: "1", start: 1_000, end: 5_000 },
      { node: "4", start: 2_000, end: 3_000 },
      { node: "6", start: 2_500, end: 6_000 },
      { node: "3", start: 3_000, end: 4_000 }
    ]
    const made = trace({ turns, ended: 7_000 })
    // Each on the first track that is free when it starts.
    assert.deepStrictEqual(nodesOf(made), [
      [2, "LoadImage (1)", 1_000, 5_000],
      [3, "CheckpointLoaderSimple (4)", 2_000, 3_000],
      [4, "CLIPTextEncode (6)", 2_500, 6_000],
      [3, "KSampler (3)", 3_000, 4_000],
      [2, "VAEDecode (8)", 5_000, 7_000]
    ])
    assert.deepStrictEqual(
      Array.map(eventsOf(made, "M"), ({ args, name, tid }) => [name, tid, args?.name]),
      [
        ["process_name", 0, "ComfyUI run 20260314-150910000-000000"],
        ["thread_name", 1, "run"],
        ["thread_name", 2, "nodes"],
        ["thread_name", 3, "nodes at the same time 2"],
        ["thread_name", 4, "nodes at the same time 3"]
      ]
    )
  })

  it.each<readonly [name: string, run: RunRecord.NodeRun, expected: Readonly<Record<string, number>>]>([
    [
      "of a node that ran once has its steps",
      { ms: 9_000, turns: 1, steps: 20, timedSteps: 19, timedMs: 2_000 },
      { steps: 20, stepsPerSecond: 9.5 }
    ],
    // The record has the steps of all its turns together, not of each.
    [
      "of a node in a loop has only how fast its steps were",
      { ms: 9_000, turns: 3, steps: 60, timedSteps: 57, timedMs: 6_000 },
      { stepsPerSecond: 9.5 }
    ],
    [
      "of a node that did one step has no speed",
      { ms: 9_000, turns: 1, steps: 1, timedSteps: 0, timedMs: 0 },
      { steps: 1 }
    ],
    ["of a node without steps has none", { ms: 9_000, turns: 1 }, {}]
  ])("a slice %s", (_, run, expected) => {
    const made = trace({ turns: [{ node: "4", start: 1_000, end: 2_000 }], nodes: { "4": run }, ended: 2_000 })
    assert.deepStrictEqual(argsOf(made), [{ node: "4", ...expected, inputs: { ckpt_name: "ink.safetensors" } }])
  })

  it.each<readonly [name: string, workflow: RunRecord.RunRecord["workflow"]]>([
    ["is not known", undefined],
    ["does not have it", {}]
  ])("names a node by its id when the workflow %s", (_, workflow) => {
    const made = trace({ workflow, turns: [{ node: "4", start: 1_000, end: 2_000 }], ended: 2_000 })
    assert.deepStrictEqual(nodesOf(made), [[2, "4", 1_000, 2_000]])
    assert.deepStrictEqual(argsOf(made), [{ node: "4" }])
  })

  // The last node ended with the run, or was still running when the record was last written.
  const turns = [
    { node: "4", start: 1_000, end: 5_000 },
    { node: "3", start: 5_000, end: 6_000 }
  ]
  const inSampler = {
    ...unfinished,
    turns: Array.take(turns, 1),
    nodes: { "4": { ms: 4_000, turns: 1 }, "3": { ms: 0, turns: 1, since: 5_000 } },
    writtenAt: DateTime.add(at, { seconds: 6 })
  }
  it.each<readonly [status: RunRecord.Status, seconds: number, more: Partial<RunRecord.RunRecord>, sampler: string]>([
    ["succeeded", 6, { turns, ended: 6_000 }, "KSampler (3)"],
    ["failed", 6, { turns, ended: 6_000, outcome: failed }, "KSampler (3), not finished"],
    ["running", 6, inSampler, "KSampler (3), not finished"],
    ["lost", 3_600, inSampler, "KSampler (3), not finished"]
  ])("says which node was not finished when the run was %s, %i s after its start", (status, seconds, more, sampler) => {
    const made = trace(more, DateTime.add(at, { seconds }))
    assert.deepStrictEqual(nodesOf(made), [
      [2, "CheckpointLoaderSimple (4)", 1_000, 5_000],
      [2, sampler, 5_000, 6_000]
    ])
    assert.strictEqual(made.otherData.status, status)
  })

  it("marks how it ended, and what came from the cache when it began to run", () => {
    assert.deepStrictEqual(momentsOf(trace({ cached: ["4", "77"], ended: 3_000 })), [
      ["2 from the cache", 1, 1_000, ["CheckpointLoaderSimple (4)", "77"]],
      ["succeeded", 1, 3_000, undefined]
    ])
    assert.deepStrictEqual(momentsOf(trace({ ended: 3_000, outcome: failed })), [["failed", 1, 3_000, undefined]])
  })

  it.effect("is JSON without anything empty in it", () =>
    Effect.gen(function* () {
      const made = RunTimeline.trace(runOf(10, allRan, { cached: ["1"] }), at)
      const text = yield* Schema.encodeEffect(Schema.fromJsonString(RunTimeline.Trace))(made)
      assert.notInclude(text, "null")
    })
  )
})
