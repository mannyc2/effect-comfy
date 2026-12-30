/** Where the time of a run went, from what ComfyUI's add-on noted of it. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Number, Option, Record, Schema } from "effect"
import { RunInside, type RunRecord } from "../../src/records/index.ts"
import { gigabyte, loadedAgain, noted, otherPrompt, ownPrompt, steps, stillLoaded, workflow } from "./notes.ts"

const spentOf = (record: RunRecord.RunRecord) => Option.getOrThrow(RunInside.spent(record))

// The parts in short: what each was, of which nodes, and how long.
const partsOf = (record: RunRecord.RunRecord) =>
  Array.map(spentOf(record).parts, (part) => {
    const nodes = RunInside.Part.match(part, {
      Between: () => [],
      Busy: ({ node }) => [node],
      Loading: (loading) => loading.nodes,
      Moving: ({ node }) => [node],
      Steps: ({ node }) => [node],
      Work: ({ node }) => [node]
    })
    const { _tag: tag, ms } = part
    return [
      tag,
      Array.join(
        Array.map(nodes, ({ node }) => node),
        " "
      ),
      ms
    ]
  })

const tagOf = ({ _tag: tag }: RunInside.Part) => tag

const changes = (before: RunRecord.RunRecord, after: RunRecord.RunRecord) =>
  Array.map(RunInside.compare(spentOf(before), spentOf(after)), ({ after: is, before: was, difference }) => [
    ...Array.map(
      Array.filter([is ?? was], (part) => part !== undefined),
      (part) => tagOf(part)
    ),
    was?.ms,
    is?.ms,
    difference
  ])

// A run of ten seconds that loads its model for six.
const loading = (more: Partial<RunInside.NodeInside>) =>
  noted({ ms: 10_000, nodes: { "4": { at: 0, ms: 9_000, spent: { reads: 6_000 }, ...more } } })

const goneFor = (prompt: string) => ({ why: "room", ago: 9_000, by: prompt }) as const

const inOrder = (record: RunRecord.RunRecord) =>
  Array.map(RunInside.moments(record), ({ at, ms, node, what }) => [node, what, at, ms])

describe("where the time went", () => {
  it("is one part for a model that is read in one node and moved in others", () => {
    const { ms, parts } = spentOf(loadedAgain)
    assert.deepStrictEqual(parts[0], {
      _tag: "Loading",
      ms: 38_300,
      nodes: [
        { node: "4", classType: "CheckpointLoaderSimple" },
        { node: "6", classType: "CLIPTextEncode" },
        { node: "3", classType: "KSampler" },
        { node: "8", classType: "VAEDecode" }
      ],
      files: ["gold.safetensors", "drawings/ink.safetensors"],
      kind: "model",
      model: "SDXL",
      size: 5.1 * gigabyte,
      read: 9.75 * gigabyte,
      reading: 30_000,
      gone: { why: "room", ago: 60_000, by: otherPrompt, from: "memory" },
      rival: undefined
    })
    assert.deepStrictEqual(Array.drop(partsOf(loadedAgain), 1), [
      ["Steps", "3", 10_500],
      ["Work", "8", 1_100],
      ["Work", "4", 500],
      ["Work", "6", 500],
      ["Between", "", 100]
    ])
    assert.strictEqual(Number.sumAll(Array.map(parts, (part) => part.ms)), ms)
  })

  it("tells why a model was gone by the node that loads it, however quick that was", () => {
    const had = { why: "room", ago: 5_000, by: otherPrompt } as const
    const custom = {
      "1": { class_type: "SomeonesLoader", inputs: { which: "~3f2a9c01b2c3" } },
      "2": { class_type: "ModelSamplingFlux", inputs: { model: ["1", 0] } },
      "3": { class_type: "KSampler", inputs: { model: ["2", 0] } }
    }
    const record = noted(
      { ms: 900, nodes: { "1": { at: 0, ms: 3, had }, "3": { at: 3, ms: 800, spent: { moves: 600 } } } },
      { workflow: custom }
    )
    const [part] = spentOf(record).parts
    assert.deepInclude(part, { _tag: "Loading", ms: 600, files: [], gone: { ...had, from: "memory" } })
  })

  it("is not known when some of the nodes were not noted", () => {
    assert.isTrue(Option.isNone(RunInside.spent(noted({ ...loadedAgain.inside, off: ["nodes"] }))))
    assert.isTrue(Option.isSome(RunInside.spent(noted({ ...loadedAgain.inside, off: ["results"] }))))
  })

  it("is not known without notes", () => {
    assert.isTrue(Option.isNone(RunInside.spent({})))
    assert.isTrue(Option.isNone(RunInside.spent(noted({ ms: 5 }))))
  })

  it("gives a node that made others the time in which none of them ran", () => {
    const record = noted({
      ms: 1_000,
      nodes: {
        "7": { at: 0, ms: 1_000 },
        "7.0.0.1": { at: 100, ms: 300 },
        "7.0.0.2": { at: 500, ms: 400, spent: { waits: 350 } }
      }
    })
    assert.deepStrictEqual(partsOf(record), [
      ["Busy", "7.0.0.2", 350],
      ["Work", "7", 300],
      ["Work", "7.0.0.1", 300],
      ["Work", "7.0.0.2", 50]
    ])
  })

  it("counts what comes in while the first step runs as loading", () => {
    const model = { node: "3", kind: "model", model: "Flux", device: "cuda:0", at: 0, ms: 20 } as const
    const nodes = { "3": { at: 0, ms: 16_000, spent: { moves: 20, casts: 4_000 }, steps: steps(10, 7_000, 1_000) } }
    const size = 12 * gigabyte
    const came = { ...model, size, was: 0, held: 11 * gigabyte, dynamic: true }
    assert.deepStrictEqual(partsOf(noted({ ms: 16_000, nodes, loads: [came] })), [
      ["Steps", "3", 10_000],
      ["Loading", "3", 6_000]
    ])
    // One that was there does not come in, so the sampler took that long for something else.
    const stayed = { ...came, was: came.held }
    const spans = [{ node: "3", what: "casts", at: 20, ms: 4_000 }] as const
    assert.deepStrictEqual(partsOf(noted({ ms: 16_000, nodes, loads: [stayed], spans })), [
      ["Steps", "3", 10_000],
      ["Work", "3", 5_980],
      ["Loading", "3", 20]
    ])
  })

  // A model of four steps on an RTX 4090, where a stopwatch says 3,720 ms: 5,130 with the loading, and 1,410 without.
  it("counts no part of the first step as loading, which the GPU computes while the last weights come", () => {
    const model = { node: "3", kind: "model", model: "Flux", device: "cuda:0", at: 10, ms: 35 } as const
    const came = { ...model, size: 12 * gigabyte, was: 0, held: 9 * gigabyte, dynamic: true }
    const loads = [came]
    const spans = [{ node: "3", what: "casts", at: 45, ms: 4_030 }] as const
    const told = [
      [1, 4_084],
      [2, 4_192],
      [3, 4_532],
      [4, 4_873]
    ] as const
    const nodes = { "3": { at: 0, ms: 5_130, spent: { moves: 35, casts: 4_030 }, steps: told } }
    const [first, second] = spentOf(noted({ ms: 5_130, nodes, loads, spans })).parts
    assert.deepInclude(first, { _tag: "Loading", ms: 3_734 })
    assert.deepInclude(second, { _tag: "Steps", ms: 1_396, steps: 4, perStep: 340 })
  })

  it("counts the weights of every model that came before the first step", () => {
    const model = {
      node: "3",
      device: "cuda:0",
      ms: 35,
      size: 12 * gigabyte,
      was: 0,
      held: 9 * gigabyte,
      dynamic: true
    }
    const loads = [
      { ...model, kind: "clip", model: "T5", at: 10 },
      { ...model, kind: "model", model: "Flux", at: 4_060 }
    ] as const
    const spans = [
      { node: "3", what: "casts", at: 45, ms: 3_950 },
      { node: "3", what: "casts", at: 4_095, ms: 4_030 }
    ] as const
    const told = [
      [1, 8_134],
      [2, 8_242],
      [3, 8_582],
      [4, 8_922]
    ] as const
    const nodes = { "3": { at: 0, ms: 9_180, spent: { moves: 70, casts: 7_980 }, steps: told } }
    assert.deepStrictEqual(partsOf(noted({ ms: 9_180, nodes, loads, spans })), [
      ["Loading", "3", 7_719],
      ["Steps", "3", 1_461]
    ])
  })

  it("counts both models of a node that uses one after the other as loading", () => {
    // With DynamicVRAM each comes in while the step after its call runs, and the first one is gone when the node ends.
    const model = { node: "3", kind: "model", model: "WAN21", device: "cuda:0", ms: 20, was: 0, dynamic: true } as const
    const size = 14 * gigabyte
    const record = noted(
      {
        ms: 48_040,
        nodes: {
          "3": {
            at: 0,
            ms: 48_040,
            spent: { moves: 40, casts: 24_000 },
            steps: [...steps(4, 15_020, 3_000), ...steps(4, 39_040, 3_000)]
          }
        },
        loads: [
          { ...model, size, at: 0, held: 0 },
          { ...model, size, at: 24_020, held: size }
        ],
        spans: [
          { node: "3", what: "casts", at: 20, ms: 12_000 },
          { node: "3", what: "casts", at: 24_040, ms: 12_000 }
        ]
      },
      {
        workflow: {
          "1": { class_type: "UNETLoader", inputs: { unet_name: "high.safetensors" } },
          "2": { class_type: "UNETLoader", inputs: { unet_name: "low.safetensors" } },
          "3": { class_type: "WanMoeKSampler", inputs: { model_high_noise: ["1", 0], model_low_noise: ["2", 0] } }
        }
      }
    )
    assert.deepStrictEqual(partsOf(record), [
      ["Loading", "3", 24_040],
      ["Steps", "3", 24_000]
    ])
    const [first, second] = spentOf(record).parts
    // Nothing tells which of the two files it was.
    assert.deepInclude(first, { files: [] })
    assert.deepInclude(second, { steps: 8, perStep: 3_000 })
  })

  it("counts from the last model that came before the first step", () => {
    const model = { node: "3", device: "cuda:0", ms: 100, was: 0, dynamic: true } as const
    const record = noted({
      ms: 16_200,
      nodes: { "3": { at: 0, ms: 16_200, spent: { moves: 200 }, steps: steps(10, 8_200, 800) } },
      loads: [
        { ...model, kind: "vae", at: 0, size: gigabyte, held: gigabyte },
        // Only after six seconds of other work.
        { ...model, kind: "model", at: 6_100, size: 5 * gigabyte, held: 5 * gigabyte }
      ]
    })
    assert.deepStrictEqual(partsOf(record), [
      ["Steps", "3", 8_000],
      ["Work", "3", 6_800],
      ["Loading", "3", 1_400]
    ])
  })

  it("says that a model is moved in every step only of a node that has steps", () => {
    const load = { node: "6", kind: "clip", device: "cuda:0", at: 0, ms: 2_000, size: 9 * gigabyte, was: 0 } as const
    const nodes = { "6": { at: 0, ms: 6_000, spent: { moves: 2_000, casts: 3_000 } } }
    const record = noted({ ms: 6_000, nodes, loads: [{ ...load, held: 5 * gigabyte }] })
    assert.deepStrictEqual(partsOf(record), [
      ["Work", "6", 4_000],
      ["Loading", "6", 2_000]
    ])
  })

  it("tells what did not fit from what came in once", () => {
    const record = noted({
      ms: 30_000,
      nodes: {
        "3": { at: 0, ms: 30_000, spent: { moves: 2_000, casts: 9_000 }, steps: steps(10, 5_000, 2_500) }
      },
      loads: [
        {
          node: "3",
          kind: "model",
          device: "cuda:0",
          at: 0,
          ms: 2_000,
          size: 20 * gigabyte,
          was: 0,
          held: 15 * gigabyte
        }
      ],
      spans: [
        { node: "3", what: "moves", at: 0, ms: 2_000 },
        { node: "3", what: "casts", at: 2_100, ms: 1_000 },
        { node: "3", what: "casts", at: 5_200, ms: 8_000 }
      ]
    })
    assert.deepStrictEqual(partsOf(record), [
      ["Steps", "3", 17_000],
      ["Moving", "3", 8_000],
      ["Loading", "3", 3_000],
      ["Work", "3", 2_000]
    ])
  })

  it("counts the steps of a node that begins to count anew", () => {
    const again = [...steps(4, 1_000, 100), ...steps(4, 2_000, 100)]
    const { parts } = spentOf(noted({ ms: 2_300, nodes: { "3": { at: 0, ms: 2_300, steps: again } } }))
    const node = { node: "3", classType: "KSampler" }
    assert.deepStrictEqual(parts, [
      { _tag: "Work", ms: 1_500, node, isOutsideSteps: true },
      { _tag: "Steps", ms: 800, node, steps: 8, perStep: 100 }
    ])
  })

  it("counts steps past the end of the count, and those of one that says nothing of most", () => {
    // A sampler that chooses its own steps goes on when the count is at its end.
    const beyond = [...steps(20, 1_000, 500), ...Array.makeBy(15, (index) => [20, 11_000 + index * 500] as const)]
    const few = [
      [1, 500],
      [21, 10_500],
      [40, 20_000]
    ] as const
    assert.deepStrictEqual(
      Array.map([beyond, few], (each) => {
        const { parts } = spentOf(noted({ ms: 20_000, nodes: { "3": { at: 0, ms: 20_000, steps: each } } }))
        return Array.findFirst(parts, (part) => tagOf(part) === "Steps").pipe(Option.getOrThrow)
      }),
      [
        { _tag: "Steps", ms: 17_500, node: { node: "3", classType: "KSampler" }, steps: 35, perStep: 500 },
        { _tag: "Steps", ms: 20_000, node: { node: "3", classType: "KSampler" }, steps: 40, perStep: 500 }
      ]
    )
  })

  it("names the ControlNet that came in, not the model that was there", () => {
    const controlled = {
      ...workflow,
      "20": { class_type: "ControlNetLoader", inputs: { control_net_name: "canny.safetensors" } },
      "21": { class_type: "ControlNetApplyAdvanced", inputs: { positive: ["6", 0], control_net: ["20", 0] } },
      "3": { class_type: "KSampler", inputs: { model: ["5", 0], positive: ["21", 0] } }
    }
    const inside = {
      ms: 9_000,
      nodes: { "3": { at: 0, ms: 9_000, spent: { moves: 4_000 }, steps: steps(10, 4_500, 500) } },
      loads: [
        {
          node: "3",
          kind: "model",
          model: "SDXL",
          device: "cuda:0",
          at: 0,
          ms: 4_000,
          size: 5 * gigabyte,
          was: 5 * gigabyte,
          held: 5 * gigabyte
        },
        {
          node: "3",
          kind: "other",
          model: "ControlNet",
          device: "cuda:0",
          at: 0,
          ms: 0,
          size: 2 * gigabyte,
          was: 0,
          held: 2 * gigabyte
        }
      ]
    } as const
    const loadingIn = (nodes: NonNullable<RunRecord.RunRecord["workflow"]>) =>
      Array.flatMap(spentOf(noted(inside, { workflow: nodes })).parts, (part) =>
        RunInside.Part.guards.Loading(part) ? [{ kind: part.kind, files: part.files, ms: part.ms }] : []
      )
    assert.deepStrictEqual(loadingIn(controlled), [{ kind: "other", files: ["canny.safetensors"], ms: 4_000 }])
    // Of two that are there nothing tells which it was.
    const two = {
      ...controlled,
      "22": { class_type: "ControlNetLoader", inputs: { control_net_name: "depth.safetensors" } },
      "23": { class_type: "ControlNetApplyAdvanced", inputs: { positive: ["21", 0], control_net: ["22", 0] } },
      "3": { class_type: "KSampler", inputs: { model: ["5", 0], positive: ["23", 0] } }
    }
    assert.deepStrictEqual(loadingIn(two), [{ kind: "other", files: [], ms: 4_000 }])
  })

  it("does not take a patch of the model for the model", () => {
    const patched = {
      "1": { class_type: "UNETLoader", inputs: { unet_name: "ink.safetensors" } },
      "2": { class_type: "ModelPatchLoader", inputs: { name: "canny.safetensors" } },
      "5": { class_type: "QwenImageDiffsynthControlnet", inputs: { model: ["1", 0], model_patch: ["2", 0] } },
      "3": { class_type: "KSampler", inputs: { model: ["5", 0] } }
    }
    const nodes = { "3": { at: 0, ms: 5_000, spent: { moves: 5_000 } } }
    const [part] = spentOf(noted({ ms: 5_000, nodes }, { workflow: patched })).parts
    assert.deepInclude(part, { _tag: "Loading", files: ["ink.safetensors"] })
  })

  it("knows one model in the nodes that a loop makes while it runs", () => {
    const load = { kind: "model", model: "SDXL", device: "cuda:0", ms: 4_000, size: 5 * gigabyte, was: 0 } as const
    const made = ["3", "10.0.0.1", "10.1.0.1"]
    const record = noted({
      ms: 12_000,
      nodes: Record.fromEntries(
        Array.map(made, (id, index) => [id, { at: index * 4_000, ms: 4_000, spent: { moves: 4_000 } }] as const)
      ),
      loads: Array.map(made, (node, index) => ({ ...load, node, at: index * 4_000, held: load.size }))
    })
    assert.deepStrictEqual(partsOf(record), [["Loading", "3 10.0.0.1 10.1.0.1", 12_000]])
  })

  it("tells why the larger of what a file gave was gone", () => {
    const load = { device: "cuda:0", was: 0 } as const
    const record = noted({
      ms: 9_000,
      nodes: {
        "6": { at: 0, ms: 1_000, spent: { moves: 1_000 } },
        "3": { at: 1_000, ms: 8_000, spent: { moves: 8_000 } }
      },
      loads: [
        { ...load, node: "6", kind: "clip", at: 0, ms: 1_000, size: 1, held: 1, gone: goneFor(ownPrompt) },
        { ...load, node: "3", kind: "model", at: 1_000, ms: 8_000, size: 5, held: 5, gone: goneFor(otherPrompt) }
      ]
    })
    assert.deepInclude(spentOf(record).parts[0], { gone: { ...goneFor(otherPrompt), from: "GPU" } })
  })

  it("does not take a LoRA for the model that it is on", () => {
    const folder = { ...workflow, "4": { class_type: "DiffusersLoader", inputs: { model_path: "tiny" } } }
    const nodes = { "3": { at: 0, ms: 5_000, spent: { moves: 5_000 } } }
    const [part] = spentOf(noted({ ms: 5_000, nodes }, { workflow: folder })).parts
    assert.deepInclude(part, { _tag: "Loading", files: [] })
  })

  it("says which two models of the run made room for each other on the GPU", () => {
    const gone = { why: "room", ago: 500, by: ownPrompt } as const
    const { loads = [], nodes = {}, ...inside } = loadedAgain.inside ?? {}
    const again = noted({
      ...inside,
      nodes: { ...nodes, "4": { at: 5, ms: 0 } },
      loads: Array.map(loads, (load) => (load.node === "3" ? { ...load, gone } : load))
    })
    const part = Array.findFirst(spentOf(again).parts, (each) => tagOf(each) === "Loading")
    assert.deepInclude(Option.getOrThrow(part), {
      gone: { ...gone, from: "GPU" },
      rival: { kind: "clip", model: "SDXLClipModel", files: ["drawings/ink.safetensors"] }
    })
  })

  it("names no file when a loader has several, unless its inputs tell which it is", () => {
    const model = { device: "cuda:0", at: 0, ms: 1_000, size: gigabyte, was: 0, held: gigabyte } as const
    const filesOf = (inputs: RunRecord.RecordedNode["inputs"]) => {
      const record = noted(
        {
          ms: 3_000,
          nodes: {
            "6": { at: 0, ms: 1_000, spent: { moves: 1_000 } },
            "8": { at: 1_000, ms: 1_000, spent: { moves: 1_000 } }
          },
          loads: [
            { ...model, node: "6", kind: "clip" },
            { ...model, node: "8", kind: "vae", size: 2 * gigabyte }
          ]
        },
        { workflow: { ...workflow, "4": { class_type: "SomeonesLoader", inputs } } }
      )
      return Array.flatMap(spentOf(record).parts, (part) => (RunInside.Part.guards.Loading(part) ? [part.files] : []))
    }
    assert.deepStrictEqual(filesOf({ clip_name1: "t5.safetensors", clip_name2: "clip_l.safetensors" }), [[]])
    // The larger of the two that it held up is what is named.
    const all = { ckpt_name: "ink.safetensors", vae_name: "clear.safetensors", lora_name: "gold.safetensors" }
    assert.deepStrictEqual(filesOf(all), [["clear.safetensors"]])
    assert.deepStrictEqual(filesOf({ ckpt_name: "ink.safetensors", lora_name: "gold.safetensors" }), [
      ["ink.safetensors"]
    ])
  })

  it("has none of a run that nothing is noted of", () => {
    assert.isTrue(Option.isNone(RunInside.spent(noted({ ms: 0, nodes: { "9": { at: 0, ms: 0 } } }))))
    assert.isTrue(Option.isNone(RunInside.spent(noted({ ms: 900 }))))
  })

  it("puts what takes longest first", () => {
    const nodes = {
      "9": { at: 0, ms: 10, check: "always" },
      "4": { at: 10, ms: 90, check: "always" },
      "3": { at: 100, ms: 9_900 }
    } as const
    assert.deepStrictEqual(
      Array.map(spentOf(noted({ ms: 10_000, nodes })).always, ({ ms, node }) => [node, ms]),
      [
        ["4", 9_990],
        ["9", 10]
      ]
    )
  })

  it("holds for a run that is still going", () => {
    const record = noted({ ms: 900, nodes: { "4": { at: 0, ms: 200 }, "3": { at: 300 } } })
    assert.deepStrictEqual(partsOf(record), [
      ["Work", "3", 600],
      ["Work", "4", 200],
      ["Between", "", 100]
    ])
  })

  it("tells what was made again, and which nodes always run", () => {
    const had = { why: "room", ago: 5_000, by: otherPrompt } as const
    const { again, always } = spentOf(
      noted({
        ms: 1_000,
        nodes: { "5": { at: 0, ms: 100, check: "always" }, "3": { at: 100, ms: 700, had }, "8": { at: 800, ms: 200 } }
      })
    )
    assert.deepStrictEqual(again, [{ node: "3", classType: "KSampler", ms: 700, gone: had }])
    assert.deepStrictEqual(always, [{ node: "5", classType: "LoraLoaderModelOnly", ms: 1_000, check: "always" }])
  })
})

describe("the parts of two runs", () => {
  it("stand side by side, those that differ most first", () => {
    assert.deepStrictEqual(changes(loadedAgain, stillLoaded), [
      ["Loading", 38_300, undefined, -38_300],
      ["Work", 500, undefined, -500],
      ["Work", 500, undefined, -500],
      ["Work", 1_100, 1_400, 300],
      ["Steps", 10_500, 10_600, 100],
      ["Between", 100, 100, 0]
    ])
  })

  it("are the same for a model in other nodes, and for a node with another id", () => {
    const nodes = { "9": { at: 0, ms: 9_000, spent: { moves: 2_000 } }, "4": { at: 9_000, ms: 900 } }
    const renumbered = { "9": workflow["3"], "5": workflow["5"], "4": workflow["4"] }
    const moved = noted({ ms: 9_900, nodes }, { workflow: renumbered })
    const read = noted({
      ms: 9_000,
      nodes: { "4": { at: 0, ms: 3_000, spent: { reads: 2_100 } }, "3": { at: 3_000, ms: 6_000 } }
    })
    assert.deepStrictEqual(changes(read, moved), [
      ["Work", 6_000, 7_000, 1_000],
      ["Loading", 2_100, 2_000, -100],
      ["Work", 900, 900, 0]
    ])
  })
})

describe("what went on, in the order that it happened", () => {
  it("tells loading from a node's own work", () => {
    assert.deepStrictEqual(inOrder(loadedAgain), [
      ["4", "reads", 5, 32_500],
      ["4", "work", 32_505, 500],
      ["6", "work", 33_005, 95],
      ["6", "moves", 33_100, 1_500],
      ["6", "work", 34_600, 405],
      ["3", "work", 35_005, 95],
      ["3", "moves", 35_100, 4_000],
      ["3", "work", 39_100, 10_405],
      ["8", "work", 49_505, 95],
      ["8", "moves", 49_600, 300],
      ["8", "work", 49_900, 1_005]
    ])
  })

  it("gives each moment to one node, and none to two", () => {
    const record = noted({
      ms: 1_000,
      nodes: { "7": { at: 0, ms: 900 }, "7.0.0.1": { at: 100, ms: 300 }, "7.0.0.2": { at: 400, ms: 200 } },
      // A look at the worker can count a moment more than the node had.
      spans: [
        { node: "7.0.0.2", what: "waits", at: 350, ms: 200 },
        { node: "7.0.0.2", what: "other", at: 560, ms: 10 }
      ]
    })
    assert.deepStrictEqual(inOrder(record), [
      ["7", "work", 0, 100],
      ["7.0.0.1", "work", 100, 300],
      ["7.0.0.2", "waits", 400, 150],
      ["7.0.0.2", "work", 550, 50],
      ["7", "work", 600, 300]
    ])
  })

  it("is empty without notes", () => {
    assert.deepStrictEqual(RunInside.moments({}), [])
  })
})

describe("what loading models took over several runs", () => {
  it("is how long it was, and how much of it for models that a run with others drove out", () => {
    const first = loading({})
    const drivenOut = loading({ had: { why: "room", ago: 60_000, by: otherPrompt } })
    const byItself = loading({ had: { why: "room", ago: 2_000, by: ownPrompt } })
    const idle = loading({ had: { why: "idle", ago: 600_000 } })
    const all = [first, drivenOut, byItself, idle]
    const other = {
      promptId: otherPrompt,
      workflow: { "1": { class_type: "UNETLoader", inputs: { unet_name: "oil.gguf" } } }
    }
    const sums = { runs: 4, ms: 40_000, loading: 24_000, again: 6_000 }
    assert.deepStrictEqual(RunInside.loaded([...all, other]), sums)
    // The same models one after another would drive each other out as well, and of an unknown run nobody can tell.
    assert.deepStrictEqual(RunInside.loaded([...all, { ...other, workflow }]), { ...sums, again: 0 })
    assert.deepStrictEqual(RunInside.loaded(all), { ...sums, again: 0 })
    // It isn't known who needed the room, nor which prompt the other run had.
    const byNobody = loading({ had: { why: "room", ago: 60_000 } })
    const unnamed = { workflow: other.workflow }
    assert.strictEqual(RunInside.loaded([byNobody, unnamed]).again, 0)
  })

  it("leaves out the runs that the add-on did not note", () => {
    const { inside: _, ...without } = loading({})
    assert.deepStrictEqual(RunInside.loaded([without, loading({})]), { runs: 1, ms: 10_000, loading: 6_000, again: 0 })
    assert.deepStrictEqual(RunInside.loaded([without]), { runs: 0, ms: 0, loading: 0, again: 0 })
  })
})

describe("what the add-on says", () => {
  // As version 0.3.0 answered on ComfyUI 0.48.0, with what a later one may add.
  const answer = {
    addOn: "0.3.0",
    state: "ended",
    began: 1_798_436_571_967,
    ms: 1_431,
    nodes: {
      "5": { at: 1, ms: 1, check: "always" },
      "1": { at: 10, ms: 15, had: { why: "melted", ago: 59, by: otherPrompt }, heat: 3 },
      "3": {
        at: 26,
        ms: 1_403,
        steps: [
          [1, 728],
          [2, 828]
        ],
        spent: { moves: 601, dreams: 12 }
      }
    },
    loads: [
      {
        node: "3",
        kind: "model",
        model: "Flux",
        device: "cpu",
        at: 26,
        ms: 601,
        size: 67_108_864,
        was: 0,
        held: 67_108_864
      }
    ],
    out: [],
    spans: [
      { node: "3", what: "moves", at: 26, ms: 601 },
      { node: "3", what: "dreams", at: 700, ms: 12 }
    ],
    off: [],
    own: 4,
    memory: { ram: { least: 9_131_274_240, total: 32_706_838_528, node: "3" }, npu: { least: 1, total: 2 } }
  }

  it.effect("is read as far as it is known", () =>
    Effect.gen(function* () {
      const inside = yield* Schema.decodeUnknownEffect(RunInside.Inside)(answer)
      assert.deepStrictEqual(inside.nodes["1"], { at: 10, ms: 15, had: { why: "other", ago: 59, by: otherPrompt } })
      assert.deepStrictEqual(inside.nodes["3"]?.spent, { moves: 601 })
      assert.deepStrictEqual(
        Array.map(inside.spans, ({ what }) => what),
        ["moves", "other"]
      )
      assert.deepStrictEqual(inside.memory, { ram: answer.memory.ram })
    })
  )
})
