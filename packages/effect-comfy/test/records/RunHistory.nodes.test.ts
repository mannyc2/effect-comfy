/** Which nodes of two runs `RunHistory` takes for the same, and what it says of those that only one of them has. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Result, Schema } from "effect"
import { Graph } from "../../src/graph/index.ts"
import { RunHistory, RunRecord } from "../../src/records/index.ts"
import * as Nodes from "../fixtures/nodes.ts"
import {
  changed,
  id,
  type More,
  node,
  outOfMemory,
  plainWith,
  run,
  sampled,
  timed,
  type Workflow,
  workflow
} from "./pictures.ts"
import { classesOf, told } from "./telling.ts"

/** What a script makes a picture with. */
interface Made {
  readonly seed?: number
  readonly text?: string
  readonly width?: number
  readonly steps?: number
  readonly loras?: ReadonlyArray<string>
  /** ControlNets, which all go by the same picture. */
  readonly nets?: ReadonlyArray<string>
  /** Whether a second sampler works on what the first one made, enlarged. */
  readonly isTwice?: boolean
  readonly isAdvanced?: boolean
}

const recorded = Schema.decodeUnknownResult(Schema.Record(Schema.String, RunRecord.RecordedNode))

/**
 * The workflow of a script that builds it for each picture, and the id that its
 * sampler has. The ids are counted, or say what the nodes do. So most of them are
 * others when a single node or value is.
 */
const built = (
  {
    isAdvanced = false,
    isTwice = false,
    loras = [],
    nets = [],
    seed = 1,
    steps = 28,
    text = "a cat",
    width = 1024
  }: Made,
  ids: Graph.Ids
): { readonly made: Workflow; readonly sampler: string } => {
  const checkpoint = Nodes.CheckpointLoaderSimple({ ckpt_name: "ink.safetensors" })
  let [model, clip]: [Graph.Output<"MODEL">, Graph.Output<"CLIP">] = [checkpoint.MODEL, checkpoint.CLIP]
  for (const file of loras) {
    const styled = Graph.unchecked("LoraLoader", { model, clip, lora_name: file })
    ;[model, clip] = [styled.output(0), styled.output(1)]
  }
  let conditions: { readonly positive: Graph.Output; readonly negative: Graph.Output } = {
    positive: Nodes.CLIPTextEncode({ text, clip }),
    negative: Nodes.CLIPTextEncode({ text: "blurry", clip })
  }
  const pose = Graph.unchecked("LoadImage", { image: "~aaaaaaaaaaaa" }).output(0)
  for (const file of nets) {
    const applied = Graph.unchecked("ControlNetApplyAdvanced", {
      ...conditions,
      control_net: Graph.unchecked("ControlNetLoader", { control_net_name: file }).output(0),
      image: pose
    })
    conditions = { positive: applied.output(0), negative: applied.output(1) }
  }
  const latent = Nodes.EmptyLatentImage({ width, height: 1024 })
  const first = isAdvanced
    ? Graph.unchecked("KSamplerAdvanced", { model, ...conditions, latent_image: latent, noise_seed: seed, steps })
    : Graph.unchecked("KSampler", { model, ...conditions, latent_image: latent, seed, steps })
  const larger = Graph.unchecked("LatentUpscaleBy", { samples: first.output(0), scale_by: 1.5 })
  const second = Graph.unchecked("KSampler", { model, ...conditions, latent_image: larger.output(0), seed, steps: 12 })
  const samples = isTwice ? second.output(0) : first.output(0)
  const image = Graph.unchecked("VAEDecode", { samples, vae: checkpoint.VAE }).output(0)
  const compiled = Graph.compile({ first, saved: Graph.unchecked("SaveImage", { images: image }) }, { ids })
  return { made: Result.getOrThrow(recorded(compiled.workflow)), sampler: compiled.ids.first }
}

/** What a run did in another way than three others which are all alike, with the patch that would undo it. */
const apart = (own: Workflow, other: Workflow): ReadonlyArray<RunHistory.Unusual> =>
  RunHistory.unusual(
    RunHistory.make([...Array.map([10, 11, 12], (second) => run(second, other)), run(20, own)]),
    id(20)
  )

const classes = (nodes: ReadonlyArray<RunHistory.NodeRef>): string =>
  classesOf(Array.map(nodes, ({ classType, node: its }) => ({ node: its, classType, helpers: [] })))

/** The same for two pictures of a script, whichever ids it gives. */
const apartAs = (own: Made, other: Made): ReadonlyArray<string> => {
  const [counted, named] = Array.map(["sequential", "content"] as const, (ids) =>
    Array.map(apart(built(own, ids).made, built(other, ids).made), ({ difference }) =>
      told(difference, (nodes) => classes(nodes))
    )
  )
  assert.deepStrictEqual(named, counted)
  return counted ?? []
}

const [gold, clay] = ["gold.safetensors", "clay.safetensors"]
const style = { loras: [gold] }

/** Pictures of a script that names the nodes after what they do, each with another seed. */
const runs = (seconds: ReadonlyArray<number>, how: Made, more: (sampler: string) => More) =>
  Array.map(seconds, (second) => {
    const { made, sampler } = built({ seed: second, ...how }, "content")
    return run(second, made, more(sampler))
  })

layer(Layer.empty)("the nodes of a workflow that is built anew each time", (it) => {
  it.effect("are the same ones when only a setting or a seed changed", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(apartAs({ seed: 2 }, {}), [])
      assert.deepStrictEqual(apartAs({ text: "a dog", seed: 2 }, {}), ["CLIPTextEncode text a dog to a cat"])
      assert.deepStrictEqual(apartAs({ width: 2048 }, {}), ["EmptyLatentImage width 2048 to 1024, height 1024 to 1024"])
    })
  )

  it.effect("are not mistaken for one that was put in between", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(apartAs(style, {}), [
        "LoraLoader to nothing, read by CLIPTextEncode+CLIPTextEncode+KSampler"
      ])
      assert.deepStrictEqual(apartAs({}, style), [
        "nothing to LoraLoader, read by CLIPTextEncode+CLIPTextEncode+KSampler"
      ])
    })
  )

  it.effect("are those in the same place when there are several of a class: a single sampler is the first of two", () =>
    Effect.sync(() => {
      const larger = "LatentUpscaleBy+KSampler"
      assert.deepStrictEqual(apartAs({ isTwice: true, steps: 40 }, {}), [
        `${larger} to nothing, read by VAEDecode`,
        "KSampler steps 40 to 28"
      ])
      assert.deepStrictEqual(apartAs({}, { isTwice: true }), [`nothing to ${larger}, read by VAEDecode`])
    })
  )

  it.effect("are told apart by their files when one run has more of them", () =>
    Effect.sync(() => {
      const loras = { loras: [gold, clay] }
      assert.deepStrictEqual(apartAs(loras, { loras: [clay] }), ["LoraLoader to nothing, read by LoraLoader"])
      assert.deepStrictEqual(apartAs(loras, style), [
        "LoraLoader to nothing, read by CLIPTextEncode+CLIPTextEncode+KSampler"
      ])
      const [nets, applied] = [{ nets: [gold, clay] }, "ControlNetApplyAdvanced (ControlNetLoader)"]
      assert.deepStrictEqual(apartAs(nets, { nets: [clay] }), [
        `${applied} to nothing, read by ControlNetApplyAdvanced`
      ])
      assert.deepStrictEqual(apartAs(nets, { nets: [gold] }), [`${applied} to nothing, read by KSampler`])
      // With as many of them, each one is what is in its place.
      assert.deepStrictEqual(apartAs(loras, { loras: [clay, gold] }), [
        `LoraLoader lora_name ${gold} to ${clay}`,
        `LoraLoader lora_name ${clay} to ${gold}`
      ])
    })
  )

  it.effect("are found past one that was swapped, so the size that changed with it shows", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(apartAs({ isAdvanced: true, width: 2048 }, {}), [
        "KSamplerAdvanced to KSampler, read by VAEDecode",
        "EmptyLatentImage width 2048 to 1024, height 1024 to 1024"
      ])
    })
  )

  it.effect("do not keep runs apart that went wrong or took long for the same reason", () =>
    Effect.sync(() => {
      const usual = runs([20, 21, 22], {}, (sampler) => timed({ [sampler]: sampled(28, 250) }))
      const large = runs([30, 31], { width: 4096 }, (sampler) => outOfMemory(sampler))
      const long = runs([40, 41], { steps: 60 }, (sampler) => timed({ [sampler]: sampled(60, 250) }))
      const history = RunHistory.make([...usual, ...large, ...long])
      assert.deepStrictEqual(
        Array.map([RunHistory.troubles(history), RunHistory.slowRuns(history)], (groups) =>
          Array.map(groups, (same) => Array.map(same, (each) => each.run))
        ),
        [[[id(31), id(30)]], [[id(41), id(40)]]]
      )
    })
  )
})

/** With a LoRA, and a second sampler that has its model from it too. */
const styledTwice: Workflow = plainWith({
  "12": node("LoraLoader", { lora_name: "gold.safetensors", strength_model: 1, model: ["4", 0], clip: ["4", 1] }),
  ...changed("6", { clip: ["12", 1] }),
  ...changed("7", { clip: ["12", 1] }),
  ...changed("3", { model: ["12", 0] }),
  "20": node("LatentUpscaleBy", { samples: ["3", 0], scale_by: 1.5 }),
  "21": node("KSampler", { seed: 1, model: ["12", 0], positive: ["6", 0], latent_image: ["20", 0] }),
  ...changed("8", { samples: ["21", 0] })
})

/** With a pose for the picture, which a ControlNet reads from another one, or from what these nodes make of it. */
const posed = (from = "31", nodes: Workflow = {}): Workflow => ({
  ...workflow(),
  "30": node("ControlNetLoader", { control_net_name: "pose.safetensors" }),
  "31": node("LoadImage", { image: "~aaaaaaaaaaaa" }),
  "33": node("ControlNetApplyAdvanced", {
    positive: ["6", 0],
    negative: ["7", 0],
    control_net: ["30", 0],
    image: [from, 0]
  }),
  ...changed("3", { positive: ["33", 0], negative: ["33", 1] }),
  ...nodes
})

/** The loader of a model that is not the checkpoint's. */
const loaded = (classType: string, file: string): Workflow => ({ "30": node(classType, { unet_name: file }) })

/** With this model, and a LoRA for it and for the text encoder of the checkpoint. */
const loadedWithLora = (loader: Workflow): Workflow =>
  plainWith({
    ...loader,
    "31": node("LoraLoader", { lora_name: "gold.safetensors", model: ["30", 0], clip: ["4", 1] }),
    ...changed("3", { model: ["31", 0] }),
    ...changed("6", { clip: ["31", 1] }),
    ...changed("7", { clip: ["31", 1] })
  })

layer(Layer.empty)("nodes that only one of two runs has", (it) => {
  it.effect("are two things when each can go without the other", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        Array.map(apart(styledTwice, plainWith()), ({ difference, patch }) => [told(difference), patch]),
        [
          [
            "LoraLoader to nothing, read by 3+6+7+21",
            {
              "3": { inputs: { model: ["4", 0] } },
              "6": { inputs: { clip: ["4", 1] } },
              "7": { inputs: { clip: ["4", 1] } },
              "21": { inputs: { model: ["4", 0] } }
            }
          ],
          ["LatentUpscaleBy+KSampler to nothing, read by 8", { "8": { inputs: { samples: ["3", 0] } } }]
        ]
      )
    })
  )

  it.effect("go by those that change what the others get, each with the ones that are only there for it", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        Array.map(apart(posed("32", { "32": node("Canny", { image: ["31", 0] }) }), workflow()), ({ difference }) =>
          told(difference)
        ),
        ["ControlNetApplyAdvanced (ControlNetLoader, Canny, LoadImage) to nothing, read by 3"]
      )
    })
  )

  it.effect("don't make those with the same ids others when there is one more like them", () =>
    Effect.sync(() => {
      const second: Workflow = {
        "40": node("ControlNetLoader", { control_net_name: "depth.safetensors" }),
        "41": node("LoadImage", { image: "~bbbbbbbbbbbb" }),
        "42": node("ControlNetApplyAdvanced", {
          positive: ["33", 0],
          negative: ["33", 1],
          control_net: ["40", 0],
          image: ["41", 0]
        }),
        ...changed("3", { positive: ["42", 0], negative: ["42", 1] })
      }
      assert.deepStrictEqual(
        Array.map(apart(posed(), posed("31", second)), ({ difference }) => told(difference)),
        ["nothing to ControlNetApplyAdvanced (ControlNetLoader, LoadImage), read by 3"]
      )
    })
  )

  it.effect("are told from where it comes from when that is not in both either", () =>
    Effect.sync(() => {
      const own = plainWith({
        ...loaded("UnetLoaderGGUF", "flux-Q8_0.gguf"),
        "31": node("LoraLoaderModelOnly", { lora_name: "gold.safetensors", model: ["30", 0] }),
        ...changed("3", { model: ["31", 0] })
      })
      const other = plainWith({ ...loaded("UNETLoader", "flux.safetensors"), ...changed("3", { model: ["30", 0] }) })
      const second = plainWith({
        "12": node("LoadImage", { image: "~aaaaaaaaaaaa" }),
        "13": node("ImageScaleBy", { image: ["12", 0], scale_by: 0.5 }),
        ...changed("3", { image2: ["13", 0] })
      })
      assert.deepStrictEqual(
        Array.map([...apart(own, other), ...apart(second, plainWith())], ({ difference }) => told(difference)),
        ["UnetLoaderGGUF+LoraLoaderModelOnly to UNETLoader, read by 3", "LoadImage+ImageScaleBy to nothing, read by 3"]
      )
    })
  )

  it.effect("are all told when they were put in between for one input, and came with something else for another", () =>
    Effect.sync(() => {
      const styled = loadedWithLora(loaded("UnetLoaderGGUF", "flux-Q8_0.gguf"))
      const other = plainWith({ ...loaded("UNETLoader", "flux.safetensors"), ...changed("3", { model: ["30", 0] }) })
      const worded = { "6": node("CLIPTextEncodeFlux", { clip_l: "~3f2a9c01b2c3", clip: ["4", 1] }) }
      const pose = "ControlNetApplyAdvanced (ControlNetLoader, LoadImage)"
      assert.deepStrictEqual(
        Array.map(
          [
            ...apart(styled, other),
            ...apart(other, styled),
            // The checkpoint is there in both, but its model goes nowhere in one of them.
            ...apart(styled, plainWith()),
            ...apart({ ...posed(), ...worded }, workflow()),
            ...apart({ ...workflow(), ...worded }, posed())
          ],
          ({ difference }) => told(difference)
        ),
        [
          "UnetLoaderGGUF+LoraLoader to UNETLoader, read by 3+6+7",
          "UNETLoader to UnetLoaderGGUF+LoraLoader, read by 3+6+7",
          "UnetLoaderGGUF+LoraLoader to nothing, read by 3+6+7",
          `CLIPTextEncodeFlux+${pose} to CLIPTextEncode, read by 3`,
          `CLIPTextEncodeFlux to CLIPTextEncode+${pose}, read by 3`
        ]
      )
    })
  )

  it.effect(
    "are not in between for an input when what the other run has there only goes through a node beside them",
    () =>
      Effect.sync(() => {
        const [one, two] = ["40", "42"]
        const loads = {
          [one]: node("LoadImage", { image: "~aaaaaaaaaaaa" }),
          [two]: node("LoadImage", { image: "~bbbbbbbbbbbb" })
        }
        const shown = (picture: string, other: string): Workflow => ({
          ...loads,
          "5": node("VAEEncode", { pixels: [picture, 0], vae: ["4", 2] }),
          "15": node("PreviewImage", { images: [other, 0] })
        })
        // The empty picture is there instead of both, and the blend is made of all of them.
        const own = plainWith({
          ...shown("41", "41"),
          "41": node("EmptyImage", { width: 1152, height: 768 }),
          "43": node("SomeBlend", { image1: ["41", 0], image2: [one, 0], image3: [two, 0], image4: ["8", 0] }),
          ...changed("9", { images: ["43", 0] })
        })
        assert.deepStrictEqual(
          Array.map(apart(own, plainWith(shown(one, two))), ({ difference }) => told(difference)),
          ["EmptyImage+SomeBlend to nothing, read by 5+9+15"]
        )
      })
  )
})
