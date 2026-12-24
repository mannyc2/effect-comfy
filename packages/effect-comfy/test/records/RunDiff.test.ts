/** What `RunDiff.compare` and `RunRecord.timesOf` make of hand-made records. */
import { assert, layer } from "@effect/vitest"
import { Array, DateTime, Effect, Layer } from "effect"
import { RunDiff, RunRecord } from "../../src/records/index.ts"
import { allRan, at, runOf, workflow } from "./runs.ts"

const compare = (before: RunRecord.RunRecord, after: RunRecord.RunRecord) => RunDiff.compare(before, after, at)

const on = (url: string, bootId?: string) => ({ server: { url, bootId } })

const guessesOf = (before: RunRecord.RunRecord, after: RunRecord.RunRecord) =>
  Array.map(compare(before, after).ranAgain, ({ from, guess, node }) => [node, guess, ...(from ?? [])])

layer(Layer.empty)("comparing two runs", (it) => {
  it.effect("says what changed, where the time went, and what probably ran again because of it", () =>
    Effect.sync(() => {
      const before = runOf(10, allRan)
      const after = runOf(
        20,
        { "6": 500, "3": 13_000, "8": 400 },
        { cached: ["4", "1"], workflow: workflow({ steps: 30, text: "~77aa01b2c3d4" }) }
      )
      const diff = compare(before, after)
      assert.deepStrictEqual(diff.workflow?.changed, [
        { before: "3", after: "3", classType: "KSampler", inputs: [{ input: "steps", before: 20, after: 30 }] },
        {
          before: "6",
          after: "6",
          classType: "CLIPTextEncode",
          inputs: [{ input: "text", before: "~3f2a9c01b2c3", after: "~77aa01b2c3d4" }]
        }
      ])
      assert.deepStrictEqual(
        Array.map(diff.nodes, ({ after: is, before: was, difference }) => [is?.node, was?.did, is?.did, difference]),
        [
          ["3", "ran", "ran", 4_000],
          ["4", "ran", "cached", -4_000],
          ["1", "ran", "cached", -100],
          ["6", "ran", "ran", 0],
          ["8", "ran", "ran", 0]
        ]
      )
      assert.deepStrictEqual(guessesOf(before, after), [
        ["3", "changed"],
        ["6", "changed"],
        ["8", "upstream", "3", "6"]
      ])
    })
  )

  it.effect("guesses at a lost cache only when the records tell of one", () =>
    Effect.sync(() => {
      const before = runOf(10, allRan, on("http://a", "1"))
      const guessed = (after: RunRecord.RunRecord) =>
        Array.dedupe(Array.map(guessesOf(before, after), ([, why]) => why))
      assert.deepStrictEqual(guessed(runOf(20, allRan, on("http://a", "2"))), ["restarted"])
      assert.deepStrictEqual(guessed(runOf(20, allRan, on("http://b", "2"))), ["otherServer"])
      assert.deepStrictEqual(guessed(runOf(20, allRan, on("http://a", "1"))), ["unknown"])
      // A ComfyUI that does not report its boots may have been restarted, or not.
      assert.deepStrictEqual(guessed(runOf(20, allRan, on("http://a"))), ["unknown"])
    })
  )

  it.effect("does not say that a node ran again when the earlier run had no result of it", () =>
    Effect.sync(() => {
      const failed = runOf(
        10,
        { "4": 4_000, "3": 100 },
        { outcome: { _tag: "Failed", node: "3", outOfMemory: false, message: "~3f2a9c01b2c3" } }
      )
      assert.deepStrictEqual(guessesOf(failed, runOf(20, allRan)), [["4", "unknown"]])
      // Nor of the earlier of the two, when they are given the wrong way round.
      assert.deepStrictEqual(guessesOf(runOf(20, allRan), runOf(10, allRan)), [])
    })
  )

  it.effect("does not call a text changed whose marks were made with another key", () =>
    Effect.sync(() => {
      const after = runOf(20, allRan, { key: "77aa01b2", workflow: workflow({ steps: 30, text: "~77aa01b2c3d4" }) })
      const diff = compare(runOf(10, allRan), after)
      assert.deepStrictEqual(
        Array.map(diff.workflow?.changed ?? [], (change) => change.after),
        ["3"]
      )
      assert.deepStrictEqual(diff.notCompared, [
        { node: "1", classType: "LoadImage", input: "image" },
        { node: "6", classType: "CLIPTextEncode", input: "text" }
      ])
    })
  )

  it.effect("compares the times of runs whose workflow is not known", () =>
    Effect.sync(() => {
      const diff = compare(runOf(10, allRan, { workflow: undefined }), runOf(20, allRan))
      assert.isUndefined(diff.workflow)
      assert.deepStrictEqual([diff.nodes, diff.ranAgain], [[], []])
      assert.strictEqual(diff.times.before.total, 15_000)
    })
  )
})

layer(Layer.empty)("where the time of a run went", (it) => {
  it.effect("counts the time in which no node ran, with nodes that run at once counted once", () =>
    Effect.sync(() => {
      const record = runOf(
        10,
        {},
        {
          turns: [
            { node: "1", start: 1_500, end: 4_000 },
            { node: "2", start: 2_000, end: 3_000 },
            { node: "3", start: 3_500, end: 6_000 }
          ],
          ended: 7_000
        }
      )
      assert.deepStrictEqual(RunRecord.timesOf(record, at), {
        total: 7_000,
        preparing: 200,
        waiting: 800,
        running: 6_000,
        outsideNodes: 1_500
      })
    })
  )

  it.effect("goes on while the run does, and stops where a lost one was last heard of", () =>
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
      assert.deepInclude(RunRecord.timesOf(record, DateTime.add(at, { seconds: 12 })), {
        total: 12_000,
        outsideNodes: 1_000
      })
      assert.deepInclude(RunRecord.timesOf(record, DateTime.add(at, { hours: 1 })), {
        total: 10_000,
        outsideNodes: 1_000
      })
    })
  )

  it.effect("is all before the queue, for a run that never was in it", () =>
    Effect.sync(() => {
      const record = runOf(10, {}, { queued: undefined, running: undefined, ended: 300 })
      assert.deepStrictEqual(RunRecord.timesOf(record, at), {
        total: 300,
        preparing: 300,
        waiting: undefined,
        running: undefined,
        outsideNodes: undefined
      })
    })
  )
})
