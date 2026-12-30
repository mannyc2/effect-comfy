/** What `RunDiff.compare` finds in two hand-made records. */
import { assert, describe, it } from "@effect/vitest"
import { Array } from "effect"
import { RunDiff, type RunRecord } from "../../src/records/index.ts"
import { notes } from "./notes.ts"
import { allRan, at, failed, runOf, workflow } from "./runs.ts"

const compare = (before: RunRecord.RunRecord, after: RunRecord.RunRecord) => RunDiff.compare(before, after, at)
const first = (more?: Partial<RunRecord.RunRecord>) => runOf(10, allRan, more)
const second = (more?: Partial<RunRecord.RunRecord>) => runOf(20, allRan, more)

const guessesOf = ({ ranAgain }: RunDiff.RunDiff) =>
  Array.map(ranAgain, ({ from, guess, node }) => [node, guess, ...(from ?? [])])

describe("two runs of a workflow that was changed", () => {
  const diff = compare(
    first(),
    runOf(
      20,
      { "6": 500, "3": 13_000, "8": 400 },
      {
        cached: ["4", "1"],
        workflow: workflow({ steps: 30, text: "~77aa01b2c3d4" })
      }
    )
  )

  it("tells which inputs changed", () => {
    assert.deepStrictEqual(diff.workflow?.changed, [
      { before: "3", after: "3", classType: "KSampler", inputs: [{ input: "steps", before: 20, after: 30 }] },
      {
        before: "6",
        after: "6",
        classType: "CLIPTextEncode",
        inputs: [{ input: "text", before: "~3f2a9c01b2c3", after: "~77aa01b2c3d4" }]
      }
    ])
    assert.deepStrictEqual(diff.notCompared, [])
  })

  it("tells where the time went, what differs most first", () => {
    assert.deepStrictEqual(
      Array.map(diff.nodes, ({ after, before, classType, difference }) => [
        classType,
        before?.did,
        before?.ms,
        after?.did,
        after?.ms,
        difference
      ]),
      [
        ["KSampler", "ran", 9_000, "ran", 13_000, 4_000],
        ["CheckpointLoaderSimple", "ran", 4_000, "cached", 0, -4_000],
        ["LoadImage", "ran", 100, "cached", 0, -100],
        ["CLIPTextEncode", "ran", 500, "ran", 500, 0],
        ["VAEDecode", "ran", 400, "ran", 400, 0]
      ]
    )
    assert.deepStrictEqual([diff.times.before.total, diff.times.after.total], [15_000, 14_900])
  })

  it("guesses that a node ran again for its own change, or for one it reads from", () => {
    // The decoder reads from the text through the sampler.
    assert.deepStrictEqual(guessesOf(diff), [
      ["3", "changed"],
      ["6", "changed"],
      ["8", "upstream", "3", "6"]
    ])
  })
})

// The sampler has its model from this node.
const withModel = (source: string) => ({
  ...workflow(),
  "3": { class_type: "KSampler", inputs: { steps: 20, model: [source, 0], positive: ["6", 0] } }
})

describe("the nodes of two runs", () => {
  it("are paired by what they are, and one that only one of the workflows has stands alone", () => {
    const { "8": decode, ...rest } = workflow()
    const upscale = { class_type: "ImageUpscale", inputs: { image: ["1", 0] } }
    const diff = compare(
      first({ workflow: { ...rest, "8": decode ?? upscale } }),
      runOf(20, { ...allRan, "8": 700 }, { workflow: { ...rest, "8": upscale } })
    )
    assert.deepStrictEqual(
      Array.map(Array.take(diff.nodes, 2), ({ after, before, classType, difference }) => [
        classType,
        before?.node,
        after?.node,
        difference
      ]),
      [
        ["ImageUpscale", undefined, "8", 700],
        ["VAEDecode", "8", undefined, -400]
      ]
    )
    // It is new, so it did not run again.
    assert.notInclude(
      Array.map(diff.ranAgain, ({ node }) => node),
      "8"
    )
  })

  it("ran again for one that was put between them", () => {
    const lora = { class_type: "LoraLoaderModelOnly", inputs: { model: ["4", 0], lora_name: "fine.safetensors" } }
    const diff = compare(first({ workflow: withModel("4") }), second({ workflow: { ...withModel("10"), "10": lora } }))
    assert.deepStrictEqual(
      Array.filter(guessesOf(diff), ([, guess]) => guess !== "unknown"),
      [
        ["3", "changed"],
        ["8", "upstream", "3", "10"]
      ]
    )
  })

  it("have the time to their first step and their speed, and what a run did not get to is none", () => {
    const sampled = { ms: 9_000, turns: 1, steps: 20, firstStepMs: 5_000, timedSteps: 19, timedMs: 2_000 }
    const { nodes } = compare(first({ nodes: { "3": sampled } }), second({ nodes: {}, outcome: failed }))
    assert.deepStrictEqual(nodes, [
      {
        classType: "KSampler",
        before: { node: "3", did: "ran", ms: 9_000, firstStepMs: 5_000, stepsPerSecond: 9.5 },
        after: { node: "3", did: "none", ms: 0 },
        difference: -9_000
      }
    ])
  })
})

describe("a node that ran again though nothing changed", () => {
  const a = "http://a"

  it.each<readonly [guess: RunDiff.Guess, before: RunRecord.Server, after: RunRecord.Server]>([
    ["restarted", { url: a, bootId: "1" }, { url: a, bootId: "2" }],
    ["otherServer", { url: a, bootId: "1" }, { url: "http://b", bootId: "2" }],
    ["otherServer", { url: a, backend: "gpu-1" }, { url: a, backend: "gpu-2" }],
    ["unknown", { url: a, bootId: "1" }, { url: a, bootId: "1" }],
    // A new version of PyTorch is no other server.
    ["unknown", { url: a, pytorch: "2.8" }, { url: a, pytorch: "2.9" }],
    // A ComfyUI that does not report its boots may have been restarted, or not.
    ["unknown", { url: a, bootId: "1" }, { url: a }],
    ["unknown", {}, {}]
  ])("is guessed to have, for %s, from %j to %j", (guess, before, after) => {
    const { ranAgain } = compare(first({ server: before }), second({ server: after }))
    assert.deepStrictEqual(Array.dedupe(Array.map(ranAgain, (again) => again.guess)), [guess])
    assert.lengthOf(ranAgain, 5)
  })

  it("is known to, when the add-on noted it", () => {
    const gone = { why: "room", ago: 60_000, by: "0b6c1c1e-8b0f-4a53-9a53-0f7a3c6b8f10" } as const
    const inside = notes({
      ms: 20,
      nodes: { "1": { at: 0, ms: 1, check: "always" }, "4": { at: 1, ms: 9, had: gone }, "6": { at: 10, ms: 9 } }
    })
    const diff = compare(first({ server: { bootId: "1" } }), second({ server: { bootId: "2" }, inside }))
    assert.deepStrictEqual(guessesOf(diff), [
      ["1", "always"],
      ["3", "always", "1"],
      ["4", "dropped"],
      ["6", "restarted"],
      ["8", "always", "1"]
    ])
    assert.deepStrictEqual(
      Array.map(diff.ranAgain, (again) => again.gone),
      [undefined, undefined, gone, undefined, undefined]
    )
    // Only the later run has notes, so there is nothing to compare.
    assert.isUndefined(diff.inside)
    assert.isNotEmpty(compare(first({ inside }), second({ inside })).inside)
  })

  it.each<readonly [name: string, before: RunRecord.RunRecord, again: ReadonlyArray<string>]>([
    ["had each result", first(), ["1", "3", "4", "6", "8"]],
    ["had them from the cache", runOf(10, {}, { cached: ["1", "4"] }), ["1", "4"]],
    ["failed in one", runOf(10, { "4": 4_000, "3": 100 }, { outcome: failed }), ["4"]],
    [
      "was lost in one",
      first({
        ended: undefined,
        outcome: undefined,
        nodes: { "4": { ms: 4_000, turns: 1 }, "3": { ms: 0, turns: 1, since: 5_000 } }
      }),
      ["4"]
    ]
  ])("is one that the earlier run had a result of, when that %s", (_, before, again) => {
    assert.deepStrictEqual(
      Array.map(compare(before, second()).ranAgain, ({ node }) => node),
      again
    )
  })

  it("is not told of runs given the wrong way round", () => {
    assert.deepStrictEqual(compare(second(), first()).ranAgain, [])
  })
})

describe("the ComfyUIs of two runs", () => {
  const server = {
    url: "http://a",
    backend: "gpu-1",
    comfyui: "0.48.0",
    pytorch: "2.8",
    python: "3.13",
    os: "linux",
    devices: [{ name: "cuda:0", vramTotal: 24 }],
    bootId: "1"
  }

  it("differ in what is not the same, but in no more than that", () => {
    const { server: changes } = compare(
      first({ server }),
      second({
        server: { ...server, comfyui: "0.50.0", devices: [...server.devices, { name: "cuda:1", vramTotal: 24 }] }
      })
    )
    assert.deepStrictEqual(changes, [
      { what: "comfyui", before: "0.48.0", after: "0.50.0" },
      { what: "devices", before: "cuda:0", after: "cuda:0, cuda:1" }
    ])
  })

  it("differ in everything that only one of the records tells", () => {
    assert.deepStrictEqual(compare(first(), second({ server })).server, [
      { what: "url", before: undefined, after: "http://a" },
      { what: "backend", before: undefined, after: "gpu-1" },
      { what: "comfyui", before: undefined, after: "0.48.0" },
      { what: "pytorch", before: undefined, after: "2.8" },
      { what: "python", before: undefined, after: "3.13" },
      { what: "os", before: undefined, after: "linux" },
      { what: "devices", before: undefined, after: "cuda:0" }
    ])
  })
})

// The class of a group node is hidden too, and says as little as a text.
const withGroup = (mark: string, steps: number, text: string) => ({
  ...workflow({ steps, text }),
  "9": { class_type: mark, inputs: { images: ["8", 0] } }
})

describe("records that do not tell all", () => {
  it("of folders with two keys are compared but for their hidden texts, which it lists", () => {
    const diff = compare(
      first({ workflow: withGroup("~00000000000b", 20, "~3f2a9c01b2c3") }),
      second({ key: "77aa01b2", workflow: withGroup("~77aa01b2c3d5", 30, "~77aa01b2c3d4") })
    )
    assert.deepStrictEqual(
      Array.map(diff.workflow?.changed ?? [], ({ after, inputs }) => [after, Array.map(inputs, ({ input }) => input)]),
      [["3", ["steps"]]]
    )
    assert.deepStrictEqual([diff.workflow?.added, diff.workflow?.removed], [[], []])
    assert.deepStrictEqual(diff.notCompared, [
      { node: "1", classType: "LoadImage", input: "image" },
      { node: "6", classType: "CLIPTextEncode", input: "text" }
    ])
  })

  it.each<readonly [text: string, before: string, after: string]>([
    ["was written", "", "~77aa01b2c3d4"],
    ["was removed", "~3f2a9c01b2c3", ""]
  ])("of two keys do tell that a text %s", (_, before, after) => {
    const diff = compare(
      first({ workflow: workflow({ text: before }) }),
      second({ key: "77aa01b2", workflow: workflow({ text: after }) })
    )
    assert.deepStrictEqual(
      Array.map(diff.workflow?.changed ?? [], ({ after: node }) => node),
      ["6"]
    )
    assert.deepStrictEqual(diff.notCompared, [{ node: "1", classType: "LoadImage", input: "image" }])
  })

  it.each<readonly [which: string, before: RunRecord.RunRecord, after: RunRecord.RunRecord]>([
    ["earlier", first({ workflow: undefined }), second()],
    ["later", first(), second({ workflow: undefined })]
  ])("have only their times compared when the %s has no workflow", (_, before, after) => {
    const { nodes, notCompared, ranAgain, times, workflow: changes } = compare(before, after)
    assert.deepStrictEqual([changes, nodes, notCompared, ranAgain], [undefined, [], [], []])
    assert.deepStrictEqual([times.before.total, times.after.total], [15_000, 15_000])
  })
})
