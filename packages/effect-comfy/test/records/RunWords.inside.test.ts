/** What a run's time went on, in English, from what ComfyUI's add-on noted of it. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Option, Record } from "effect"
import { RunInside, type RunRecord, RunWords } from "../../src/records/index.ts"
import { gigabyte, loadedAgain, noted, otherPrompt, ownPrompt, steps, stillLoaded, workflow } from "./notes.ts"

const spentOf = (record: RunRecord.RunRecord) => Option.getOrThrow(RunInside.spent(record))
const went = (record: RunRecord.RunRecord) => RunWords.went(spentOf(record))
const whyWent = (record: RunRecord.RunRecord, others: RunWords.Others = {}) =>
  RunWords.whyWent(spentOf(record), { prompt: ownPrompt, ...others })

// A run of one second that loads its model for 800 ms, which had gone for this reason.
const gone = (had: RunInside.Gone) =>
  noted({ ms: 10_000, nodes: { "4": { at: 0, ms: 9_000, spent: { reads: 8_000 }, had } } })

// A run that was loading its model for `ms` out of `all`.
const loadedFor = (ms: number, all: number) =>
  noted({ ms: all, nodes: { "4": { at: 0, ms: all, spent: { reads: ms } } } })

const isOther = (prompt: string) => prompt === otherPrompt

const differed = (before: RunRecord.RunRecord, after: RunRecord.RunRecord) =>
  RunWords.differed(spentOf(before), spentOf(after))

// Twenty steps, with whatever else the sampler was busy with.
const sampled = (each: number, more: Partial<RunInside.NodeInside> = {}, count = 20) => {
  const { moves = 0, waits = 0 } = more.spent ?? {}
  const ms = moves + waits + count * each
  return noted({ ms, nodes: { "3": { at: 0, ms, steps: steps(count, moves + waits + each, each), ...more } } })
}

// Two runs that differ in how long their model took to load.
const loadedIn = (before: number, after: number) =>
  differed(sampled(500, { spent: { moves: before } }), sampled(500, { spent: { moves: after } }))

describe("what most of the time went on", () => {
  it("is a model that ComfyUI had a moment before", () => {
    assert.strictEqual(
      went(loadedAgain),
      "38 of 51 seconds went on loading a model that ComfyUI had just dropped from memory"
    )
  })

  it("is said as the model went", () => {
    const start = "8 of 10 seconds went on loading a model that ComfyUI had "
    assert.strictEqual(went(gone({ why: "room", ago: 9_000_000 })), `${start}dropped from memory`)
    assert.strictEqual(went(gone({ why: "emptied", ago: 9 })), `${start}been told to drop`)
    assert.strictEqual(went(gone({ why: "idle", ago: 9 })), `${start}dropped while nobody used it`)
    assert.strictEqual(went(gone({ why: "other", ago: 9 })), `${start}had before`)
  })

  it("is the first time that a model is loaded, and how many there are", () => {
    const nodes = {
      "4": { at: 0, ms: 5_000, spent: { reads: 5_000 } },
      "9": { at: 5_000, ms: 3_000, spent: { reads: 3_000 } },
      "3": { at: 8_000, ms: 4_000 }
    }
    assert.strictEqual(went(noted({ ms: 12_000, nodes })), "8 of 12 seconds went on loading 2 models")
  })

  it("tells the models that ComfyUI had from those it had not, and why when that is the same for all", () => {
    const files = { ...workflow, "14": { class_type: "UNETLoader", inputs: { unet_name: "gouache.safetensors" } } }
    const two = (one?: RunInside.Gone, other?: RunInside.Gone, ms = 9_000) => {
      const nodes = {
        "4": { at: 0, ms: 10_000, spent: { reads: 10_000 }, had: one },
        "14": { at: 10_000, ms, spent: { reads: ms }, had: other },
        "3": { at: 10_000 + ms, ms: 9_000 }
      }
      return went(noted({ ms: 19_000 + ms, nodes }, { workflow: files }))
    }
    const room = { why: "room", ago: 60_000, by: otherPrompt } as const
    const start = "19 of 28 seconds went on loading 2 models"
    assert.strictEqual(two(room), `${start}, 10 seconds of it on one that ComfyUI had just dropped from memory`)
    assert.strictEqual(two(room, room), `${start} that ComfyUI had just dropped from memory`)
    assert.strictEqual(two(room, { why: "emptied", ago: 9 }), `${start} that ComfyUI had had before`)
    // A small one next to it does not count.
    assert.strictEqual(two(undefined, room, 300), "10 of 19 seconds went on loading a model")
  })

  it("is said in milliseconds where that says more", () => {
    assert.strictEqual(
      went(noted({ ms: 40, nodes: { "9": { at: 1, ms: 38 } } }, { workflow: {} })),
      "38 of 40 ms went on node 9"
    )
    const many = Record.fromEntries(Array.makeBy(100, (index) => [`${index}`, { at: index * 400, ms: 400 }] as const))
    assert.strictEqual(went(noted({ ms: 40_000, nodes: many })), "no part of the 40 seconds took longer than 400 ms")
  })

  it("is told in one unit, as exact as its share asks for", () => {
    assert.strictEqual(went(loadedFor(89_000, 95_000)), "89 of 95 seconds went on loading a model")
    assert.strictEqual(went(loadedFor(91_000, 149_000)), "1.5 of 2.5 minutes went on loading a model")
    assert.strictEqual(went(loadedFor(600_000, 1_000_000)), "10 of 17 minutes went on loading a model")
    assert.strictEqual(went(loadedFor(150_000, 290_000)), "2.5 of 4.8 minutes went on loading a model")
  })

  it("is the steps of all nodes together, when that is more than all loading", () => {
    const sampler = { spent: { moves: 22_000 }, steps: steps(10, 25_000, 3_000) }
    const second = { ...sampler, steps: steps(10, 84_000, 3_000) }
    const nodes = { "3": { at: 0, ms: 58_000, ...sampler }, "12": { at: 59_000, ms: 58_000, ...second } }
    const two = {
      ...workflow,
      "11": { class_type: "UNETLoader", inputs: { unet_name: "gouache.safetensors" } },
      "12": { class_type: "KSamplerAdvanced", inputs: { model: ["11", 0], latent_image: ["3", 0] } }
    }
    assert.strictEqual(
      went(noted({ ms: 117_000, nodes }, { workflow: two })),
      "60 of 117 seconds went on the 20 steps of 2 nodes"
    )
  })

  it("does not count the tiles of an upscaler with the steps of a sampler", () => {
    const nodes = {
      "3": { at: 0, ms: 7_000, steps: steps(20, 350, 350) },
      "7": { at: 7_000, ms: 18_000, steps: steps(36, 7_500, 500) }
    }
    const upscaled = { ...workflow, "7": { class_type: "ImageUpscaleWithModel", inputs: { image: ["8", 0] } } }
    assert.strictEqual(
      went(noted({ ms: 27_000, nodes }, { workflow: upscaled })),
      "18 of 27 seconds went on the 36 steps of the upscaler"
    )
  })

  it("is all of the time, when nothing else took any", () => {
    assert.strictEqual(went(loadedFor(9_980, 10_000)), "all 10 seconds went on loading a model")
    assert.strictEqual(went(sampled(90)), "all 1.8 seconds went on the 20 steps of the sampler")
  })

  it("tells the steps of a node from what else it did", () => {
    const sampler = { at: 0, ms: 64_000, steps: steps(4, 1_000, 1_000) }
    assert.strictEqual(
      went(noted({ ms: 70_000, nodes: { "3": sampler } })),
      "60 of 70 seconds went on what the sampler did outside its steps"
    )
  })

  it("is what the nodes did, when that took longer", () => {
    const sampler = { at: 0, ms: 9_400, spent: { moves: 1_000 }, steps: steps(20, 1_400, 420) }
    assert.strictEqual(
      went(noted({ ms: 9_500, nodes: { "3": sampler } })),
      "8.4 of 9.5 seconds went on the 20 steps of the sampler"
    )
    const decode = { at: 0, ms: 100_000 }
    assert.strictEqual(went(noted({ ms: 180_000, nodes: { "8": decode } })), "1.7 of 3 minutes went on the decoder")
    const api = { at: 0, ms: 50_000, spent: { waits: 40_000 } }
    assert.strictEqual(
      went(noted({ ms: 180_000, nodes: { "9": api } }, { workflow: {} })),
      "2.2 of 3 minutes went on ComfyUI's own work between the nodes"
    )
    assert.strictEqual(
      went(noted({ ms: 50_000, nodes: { "9": api } }, { workflow: {} })),
      "40 of 50 seconds went on an answer from elsewhere that node 9 waited for"
    )
  })
})

describe("why it went there", () => {
  it("begins with how long the run had waited, when that is much", () => {
    const { inside, workflow: nodes } = sampled(90)
    const waited = (ms: number) => whyWent({ ...sampled(90), inside, workflow: nodes, queued: 100, running: 100 + ms })
    assert.strictEqual(waited(5_700), "Before that it waited 5.7 seconds in ComfyUI's queue.")
    assert.strictEqual(waited(800), "")
  })

  it("names a model by its class when its file is not known", () => {
    const load = { kind: "model", device: "cuda:0", was: 0, size: gigabyte, held: gigabyte, ms: 4_000 } as const
    const node = { ms: 4_000, spent: { moves: 4_000 } }
    const two = noted(
      {
        ms: 10_000,
        nodes: { "1": { ...node, at: 0 }, "2": { ...node, at: 4_000 } },
        loads: [
          { ...load, node: "1", model: "Flux", at: 0 },
          { ...load, node: "2", model: "SDXL", at: 4_000 }
        ]
      },
      { workflow: {} }
    )
    assert.strictEqual(whyWent(two), "Loading the Flux model took 4 seconds. Loading the SDXL model took 4 seconds.")
  })

  it("names the run in which it went, and says what helps when that used other models", () => {
    const start = "ComfyUI had ink in memory until "
    const disk = ", 60 seconds before. 9.8 GB came from the disk, at 325 MB a second."
    assert.strictEqual(whyWent(loadedAgain), `${start}another run${disk}`)
    assert.strictEqual(
      whyWent(loadedAgain, { nameOf: (prompt) => (isOther(prompt) ? "run 5f0c1a" : undefined) }),
      `${start}run 5f0c1a${disk}`
    )
    assert.strictEqual(
      whyWent(loadedAgain, { hasOtherModels: (prompt) => isOther(prompt) }),
      `${start}another run${disk} Runs with the same models one after another load them once.`
    )
  })

  it("tells of the disk only when most of the model came from there", () => {
    const load = { node: "3", kind: "model", device: "cuda:0", at: 6_000, ms: 9_000, was: 0 } as const
    const read = (count: number, more: Partial<RunInside.NodeInside> = {}) =>
      whyWent(
        noted({
          ms: 16_000,
          nodes: {
            "4": { at: 0, ms: 6_000, spent: { reads: 6_000 }, read: count, ...more },
            "3": { at: 6_000, ms: 10_000, spent: { moves: 9_000 } }
          },
          loads: [{ ...load, size: 12 * gigabyte, held: 12 * gigabyte }]
        })
      )
    // How long the model took to get to the GPU says nothing of the disk.
    assert.strictEqual(read(12 * gigabyte, { reading: 6_000 }), "12 GB came from the disk, at 2 GB a second.")
    assert.strictEqual(read(12 * gigabyte), "12 GB came from the disk.")
    // Linux had the rest of the file in memory.
    assert.strictEqual(read(0.6 * gigabyte, { reading: 5_000 }), "")
  })

  it("says how a model went otherwise", () => {
    const start = "ComfyUI had ink in memory until "
    assert.strictEqual(
      whyWent(gone({ why: "emptied", ago: 120_000 })),
      `${start}it was told to free its memory, 2 minutes before.`
    )
    assert.strictEqual(whyWent(gone({ why: "idle", ago: 9 })), `${start}nobody had used it for a while.`)
    assert.strictEqual(whyWent(gone({ why: "other", ago: 5_000 })), "ComfyUI still had ink in memory 5 seconds before.")
    assert.strictEqual(whyWent(gone({ why: "room", ago: 5_000 })), `${start}it needed the room, 5 seconds before.`)
  })

  it("tells the GPU from the memory, and the own run from others", () => {
    const model = { node: "3", kind: "model", device: "cuda:0", at: 0, ms: 6_000, size: 12 * gigabyte, was: 0 } as const
    const moved = (had: RunInside.Gone) =>
      noted({
        ms: 10_000,
        nodes: { "3": { at: 0, ms: 10_000, spent: { moves: 6_000 }, steps: steps(4, 7_000, 1_000) } },
        loads: [{ ...model, held: model.size, gone: had }]
      })
    const own = moved({ why: "room", ago: 3_000, by: ownPrompt, for: { kind: "vae", model: "AutoencoderKL" } })
    assert.strictEqual(went(own), "6 of 10 seconds went on loading a model that ComfyUI had just moved off the GPU")
    assert.strictEqual(whyWent(own), "Earlier in the same run, ink had to make room for the VAE.")
    assert.strictEqual(
      whyWent(moved({ why: "room", ago: 3_000, by: otherPrompt, for: { kind: "model" } })),
      "ComfyUI had ink on the GPU until another run needed the room for another model, 3 seconds before."
    )
  })

  it("says that two models take turns on the GPU", () => {
    const load = { kind: "model", device: "cuda:0", was: 0, size: 12 * gigabyte, held: 12 * gigabyte } as const
    const byClip = { why: "room", ago: 3_000, by: ownPrompt, for: { kind: "clip", model: "FluxClip" } } as const
    const byModel = { why: "room", ago: 9_000, by: otherPrompt, for: { kind: "model", model: "Flux" } } as const
    const inTurn = (nodes: RunRecord.RunRecord["workflow"], had: RunInside.Gone = byClip) =>
      whyWent(
        noted(
          {
            ms: 20_000,
            nodes: {
              "6": { at: 0, ms: 4_000, spent: { moves: 3_500 } },
              "3": { at: 4_000, ms: 16_000, spent: { moves: 9_000 }, steps: steps(4, 14_000, 1_000) }
            },
            loads: [
              { ...load, node: "6", kind: "clip", model: "FluxClip", at: 0, ms: 3_500, gone: byModel },
              { ...load, node: "3", model: "Flux", at: 4_000, ms: 9_000, gone: had }
            ],
            out: [{ node: "6", kind: "model", model: "Flux", at: 3_500, freed: 12 * gigabyte }]
          },
          { workflow: nodes }
        )
      )
    assert.strictEqual(inTurn(workflow), "On the GPU, the text encoder and the model of ink took turns.")
    const apart = {
      ...workflow,
      "7": { class_type: "CLIPLoader", inputs: { clip_name: "letters.safetensors" } },
      "6": { class_type: "CLIPTextEncode", inputs: { text: "~3f2a9c01b2c3", clip: ["7", 0] } }
    }
    assert.strictEqual(
      inTurn(apart),
      "Loading ink took 9 seconds. On the GPU, ink and letters took turns. Loading letters took 3.5 seconds."
    )
    // Another run's model drove this one out before the two met.
    assert.strictEqual(
      inTurn(apart, { why: "room", ago: 60_000, by: otherPrompt, for: { kind: "model", model: "SDXL" } }),
      "Loading ink took 9 seconds. " +
        "ComfyUI had ink on the GPU until another run needed the room for another model, 60 seconds before. " +
        "Loading letters took 3.5 seconds. On the GPU, letters and ink took turns."
    )
  })

  it("says how much of a model fitted", () => {
    const record = noted({
      ms: 30_000,
      nodes: { "3": { at: 0, ms: 30_000, spent: { casts: 12_000 }, steps: steps(10, 3_000, 3_000) } },
      loads: [
        {
          node: "3",
          kind: "model",
          device: "cuda:0",
          at: 0,
          ms: 0,
          size: 20 * 1024 ** 3,
          was: 15 * 1024 ** 3,
          held: 15 * 1024 ** 3
        }
      ]
    })
    assert.strictEqual(
      whyWent(record),
      "Only 15 GB of the 20 GB of the model fitted on the GPU. " +
        "The rest was moved there again in every step, which took 12 seconds."
    )
  })

  it("says what was made again, and which node had it so", () => {
    const had = { why: "room", ago: 60_000, by: otherPrompt } as const
    const nodes = { "5": { at: 0, ms: 100, check: "always" }, "3": { at: 100, ms: 9_800, had } } as const
    assert.strictEqual(
      whyWent(noted({ ms: 10_000, nodes })),
      "ComfyUI had the result of the sampler in memory until another run, 60 seconds before, " +
        "and making it again took 9.8 seconds. " +
        "The LoRA runs every time, because its own code asks for it, " +
        "and it took 9.9 seconds with all that comes after it."
    )
  })

  it("says what is moved to the GPU again and again", () => {
    const size = 20 * 1024 ** 3
    const came = {
      node: "3",
      kind: "model",
      device: "cuda:0",
      at: 0,
      ms: 0,
      size,
      was: size / 2,
      held: size / 2
    } as const
    const sampler = { at: 0, ms: 60_000, spent: { casts: 40_000 }, steps: steps(20, 3_000, 3_000) }
    const moving = (dynamic?: true) => noted({ ms: 60_000, nodes: { "3": sampler }, loads: [{ ...came, dynamic }] })
    assert.strictEqual(
      went(moving()),
      "40 of 60 seconds went on moving the part of the model that did not fit on the GPU"
    )
    assert.strictEqual(
      whyWent(moving()),
      "Only 10 GB of the 20 GB of the model fitted on the GPU. The rest was moved there again in every step."
    )
    // With DynamicVRAM it isn't known how much of it stays.
    assert.strictEqual(
      went(moving(true)),
      "40 of 60 seconds went on moving the weights of the model to the GPU again in every step"
    )
    assert.strictEqual(whyWent(moving(true)), "")
    const slower = noted({
      ms: 100_000,
      nodes: { "3": { ...sampler, ms: 100_000, spent: { casts: 40_000 }, steps: steps(20, 5_000, 5_000) } },
      loads: [{ ...came, dynamic: true }]
    })
    assert.strictEqual(
      whyWent(slower),
      "Moving the weights of the model to the GPU again in every step took 40 seconds."
    )
  })

  it("is empty when there is nothing to say", () => {
    assert.strictEqual(whyWent(noted({ ms: 9_500, nodes: { "3": { at: 0, ms: 9_500 } } })), "")
  })
})

describe("why the later of two runs took longer, or less", () => {
  it("is a model that had to be loaded, or did not", () => {
    assert.strictEqual(
      differed(stillLoaded, loadedAgain),
      "the later run took 39 seconds longer, nearly all of it for loading ink, which ComfyUI had just dropped from memory"
    )
    assert.strictEqual(
      differed(loadedAgain, stillLoaded),
      "the later run took 39 seconds less, nearly all of it as ink did not have to be loaded"
    )
    assert.strictEqual(
      differed(sampled(500, { spent: { moves: 2_000 } }), sampled(500, { spent: { moves: 9_000 } })),
      "the later run took 7 seconds longer, nearly all of it as loading ink took 9 seconds instead of 2"
    )
  })

  it("gives both times in one unit, unless they are far apart", () => {
    assert.include(loadedIn(20, 13_000), "loading ink took 13 seconds instead of 20 ms")
    assert.include(loadedIn(13_000, 20), "loading ink took 20 ms instead of 13 seconds")
    assert.include(loadedIn(900, 3_000), "loading ink took 3 seconds instead of 0.9")
    assert.include(loadedIn(100_000, 140_000), "loading ink took 140 seconds instead of 100")
    assert.include(loadedIn(150_000, 300_000), "loading ink took 5 minutes instead of 2.5")
  })

  it("is the steps, by how many there were and how long each took", () => {
    assert.strictEqual(
      differed(sampled(500), sampled(500, {}, 30)),
      "the later run took 5 seconds longer, nearly all of it for 30 steps instead of 20"
    )
    assert.strictEqual(
      differed(sampled(1_500), sampled(400)),
      "the later run took 22 seconds less, nearly all of it as each step of the sampler took 400 ms instead of 1.5 seconds"
    )
    // What changed the time more, when both did.
    assert.strictEqual(
      differed(sampled(500), sampled(2_000, {}, 21)),
      "the later run took 32 seconds longer, nearly all of it as each step of the sampler took 2 seconds instead of 500 ms"
    )
    assert.strictEqual(
      differed(sampled(1_000), sampled(200, {}, 30)),
      "the later run took 14 seconds less, nearly all of it as each step of the sampler took 200 ms instead of 1 second"
    )
    assert.strictEqual(
      differed(sampled(1_000), sampled(1_020, {}, 40)),
      "the later run took 21 seconds longer, nearly all of it for 40 steps instead of 20"
    )
    // Both, when each did a good part of it.
    assert.strictEqual(
      differed(sampled(500), sampled(740, {}, 40)),
      "the later run took 20 seconds longer, " +
        "nearly all of it for 40 steps instead of 20, which took 740 ms each instead of 500 ms"
    )
  })

  it("is the wait in the queue, which counts with the run", () => {
    const quick = { ...sampled(500), queued: 0, running: 10 }
    const late = { ...sampled(150), queued: 0, running: 9_700 }
    assert.strictEqual(
      differed(quick, late),
      "the later run took 2.7 seconds longer, nearly all of it as the wait in ComfyUI's queue took 9.7 seconds instead of 10 ms"
    )
    assert.strictEqual(
      differed(late, quick),
      "the later run took 2.7 seconds less, nearly all of it as the wait in ComfyUI's queue took 10 ms instead of 9.7 seconds"
    )
  })

  it("is a node that ran in one of them alone", () => {
    const decode = { at: 20_000, ms: 1_500 }
    const both = noted({
      ms: 21_500,
      nodes: { "3": { at: 0, ms: 20_000, spent: { casts: 9_000 }, steps: steps(10, 2_000, 2_000) }, "8": decode },
      loads: [
        {
          node: "3",
          kind: "model",
          device: "cuda:0",
          at: 0,
          ms: 0,
          size: 20 * gigabyte,
          was: 15 * gigabyte,
          held: 15 * gigabyte
        }
      ]
    })
    const one = noted({ ms: 1_500, nodes: { "8": { ...decode, at: 0 } } })
    assert.strictEqual(
      differed(both, one),
      "the later run took 20 seconds less, nearly all of it as the sampler did not run"
    )
    assert.strictEqual(
      differed(one, both),
      "the later run took 20 seconds longer, nearly all of it for the sampler, which did not run in the earlier one"
    )
  })

  it("does not say that a node did not run when it was loading its model", () => {
    const ran = { at: 0, ms: 9_000, spent: { moves: 9_000 } }
    const stopped = noted({ ms: 9_000, nodes: { "3": ran } })
    const whole = noted({ ms: 29_000, nodes: { "3": { ...ran, ms: 29_000, steps: steps(20, 10_000, 1_000) } } })
    assert.strictEqual(
      differed(stopped, whole),
      "the later run took 20 seconds longer, nearly all of it for the 20 steps of the sampler"
    )
    assert.strictEqual(
      differed(whole, stopped),
      "the later run took 20 seconds less, nearly all of it without the 20 steps of the sampler"
    )
  })

  it("knows a node that has another id in the later run", () => {
    const load = { kind: "model", device: "cuda:0", at: 0, ms: 0, size: 20 * gigabyte, was: 0 } as const
    const run = (id: string, held: number, casts: number, each: number) => {
      const node = { at: 0, ms: 10 * each, spent: { casts }, steps: steps(10, each, each) }
      const renamed = { [id]: { class_type: "KSampler", inputs: { model: ["4", 0] } } }
      return noted(
        { ms: node.ms, nodes: { [id]: node }, loads: [{ ...load, node: id, held }] },
        { workflow: { ...workflow, ...renamed } }
      )
    }
    assert.strictEqual(
      differed(run("3", 20 * gigabyte, 0, 1_000), run("31", 10 * gigabyte, 30_000, 4_000)),
      "the later run took 30 seconds longer, " +
        "nearly all of it for moving the part of the model that did not fit on the GPU"
    )
  })

  it("is something else that a node waited for", () => {
    assert.strictEqual(
      differed(sampled(100), sampled(150, { spent: { waits: 2_000 } })),
      "the later run took 3 seconds longer, most of it for an answer from elsewhere that the sampler waited for"
    )
  })

  it("is nothing when both took about as long", () => {
    assert.strictEqual(differed(sampled(500), sampled(510)), "both runs took about as long")
    assert.strictEqual(differed(sampled(10), sampled(30)), "both runs took about as long")
  })
})

describe("what loading models took over several runs", () => {
  it("is said with what was loaded again, once that counts", () => {
    const sums = [
      { runs: 40, ms: 3_060_000, loading: 1_320_000, again: 1_080_000 },
      { runs: 1, ms: 51_000, loading: 38_000, again: 38_000 },
      { runs: 3, ms: 60_000, loading: 38_000, again: 2_000 },
      { runs: 3, ms: 60_000, loading: 38_000, again: 0 }
    ]
    assert.deepStrictEqual(
      Array.map(sums, (loaded) => RunWords.loaded(loaded)),
      [
        "22 of 51 minutes in 40 runs went on loading models, 18 minutes of it on models that ComfyUI had dropped for those of another run",
        "38 of 51 seconds in one run went on loading models, all of it on models that ComfyUI had dropped for those of another run",
        "38 of 60 seconds in 3 runs went on loading models",
        "38 of 60 seconds in 3 runs went on loading models"
      ]
    )
  })
})
