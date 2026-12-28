/**
 * What `Graph.validate` finds wrong with a workflow, in a few words each:
 * `WorkflowProblem.test.ts` has the sentences that a caller gets.
 * `test/recorded/GalleryProblems.test.ts` compares it with what a real ComfyUI refused.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Predicate, Record } from "effect"
import { Graph } from "../../src/graph/index.ts"
import { WorkflowProblem } from "../../src/workflow/index.ts"
import * as Nodes from "../fixtures/nodes.ts"
import { brief } from "../templates.ts"
import { BatchImages, LoadLoras, References, Remesh, SaveImageAdvanced } from "./dynamicClasses.ts"
import { saved, type Workflow } from "./workflows.ts"

const Problem = WorkflowProblem.WorkflowProblem

type Inputs = Readonly<Record<string, unknown>>

const Unread = Graph.node("Unread", {
  inputs: { any: Graph.opaque("ANY"), number: Graph.opaque("INT"), text: Graph.link("STRING") },
  outputs: [["IMAGE", "IMAGE"]]
})

const Values = Graph.node("Values", {
  inputs: {
    whole: Graph.int(),
    number: Graph.float(),
    text: Graph.string(),
    flag: Graph.boolean(),
    size: Graph.combo(["auto", 512]),
    list: Graph.link("ARRAY"),
    unread: Graph.opaque("ANY")
  },
  outputs: []
})

const Frames = Graph.node("Frames", {
  inputs: { frames: Graph.dynamicGroup({ seconds: Graph.float() }, { min: 3, max: 9 }) },
  outputs: []
})

const classes = {
  ...Nodes,
  BatchImages,
  Frames,
  LoadLoras,
  ReferenceMultiLatent: References,
  Remesh,
  SaveImageAdvanced,
  Unread,
  Values
}

const node = (classType: string, inputs: Inputs = {}) => ({ class_type: classType, inputs })

// The saved workflow with `inputs` set on a node, or left out where `undefined`.
const changed = (id: string, inputs: Inputs): Workflow =>
  Record.map(saved, (each, key) =>
    key === id
      ? { ...each, inputs: Record.filter({ ...each.inputs, ...inputs }, (value) => Predicate.isNotUndefined(value)) }
      : each
  )

// The nodes the workflow has besides one that reads its picture and mask.
const photo = { "1": node("LoadImage", { image: "cat.png" }) }

// A node of a class that reads that photo.
const reading = (classType: string, inputs: Inputs): Workflow => ({ ...photo, "2": node(classType, inputs) })

const scaled = (inputs: Inputs) =>
  reading("ImageScaleBy", { image: ["1", 0], upscale_method: "area", scale_by: 2, ...inputs })

const saving = (inputs: Inputs) => reading("SaveImageAdvanced", { images: ["1", 0], ...inputs })

const withLoras = (inputs: Inputs): Workflow => ({
  "1": node("CheckpointLoaderSimple", { ckpt_name: "base.safetensors" }),
  "2": node("LoadLoraModel", { model: ["1", 0], ...inputs })
})

const lora = { "loras.0.lora_name": "a.safetensors", "loras.0.strength": 1 }

const problemsOf = (workflow: Workflow) => Array.map(Graph.validate(workflow, classes), (problem) => brief(problem))

describe("Graph.validate", () => {
  it.each<readonly [what: string, workflow: Workflow]>([
    ["a workflow of the classes it is given", saved],
    ["an optional input left out", scaled({})],
    ["any name for a file, which only the server knows", changed("4", { ckpt_name: "never-seen.ckpt" })],
    ["a choice wrapped as a list's value is", scaled({ upscale_method: { __value__: "area" } })],
    [
      "several choices for a combo that does not say whether it takes them",
      scaled({ upscale_method: { __value__: ["area", "bilinear"] } })
    ],
    ["a value for an input that takes links, as ComfyUI does not check it", changed("8", { vae: "#ff0000" })],
    ["a wrapped list for one", changed("8", { vae: { __value__: ["cat", 2, 1] } })],
    [
      "a wrapped list on an input that the class does not declare, whatever it looks like, as ComfyUI passes over it",
      changed("8", { sizes: { __value__: ["4", 2] }, itself: { __value__: ["8", 0] } })
    ],
    [
      "either type an input takes, and any for `*`",
      reading("ExampleDynamic", { either: ["1", 1], anything: ["1", 0] })
    ],
    ["anything for an input that could not be read", reading("Unread", { any: ["1", 0], number: "seven", text: 5 })],
    [
      "as many copies as an Autogrow asks for",
      reading("BatchImagesNode", { "images.image0": ["1", 0], "images.image1": ["1", 0] })
    ],
    ["no copies of an optional input, whatever its Autogrow's minimum", { "1": node("ReferenceMultiLatent") }],
    ["no option for a DynamicCombo that may be left out", { "1": node("Remesh") }],
    ["an option with the inputs it adds", saving({ format: "png", "format.bit_depth": "16-bit" })],
    ["rows, one without its optional field", withLoras(lora)]
  ])("finds nothing wrong with %s", (_what, workflow) => {
    assert.deepStrictEqual(problemsOf(workflow), [])
  })

  it.each<readonly [what: string, workflow: Workflow, problems: ReadonlyArray<string>]>([
    ["a class near one by its name", { "1": node("KSamplr") }, ["UnknownNodeClass 1: KSamplr, near KSampler"]],
    [
      "a class near one by its title",
      { "1": node("LoadCheckpoint") },
      ["UnknownNodeClass 1: LoadCheckpoint, near CheckpointLoaderSimple"]
    ],
    [
      "a class near none, and nothing about the links from it",
      { ...saved, "4": node("Mystery") },
      ["UnknownNodeClass 4: Mystery"]
    ],
    ["a required input left out, whatever its default", changed("3", { steps: undefined }), ["MissingInput 3.steps"]],
    ["a number for text", changed("6", { text: 5 }), ["WrongKind 6.text: 5 for STRING"]],
    ["text for a whole number", changed("3", { steps: "20" }), ['WrongKind 3.steps: "20" for INT']],
    ["text for a number", scaled({ scale_by: "2" }), ['WrongKind 2.scale_by: "2" for FLOAT']],
    ["a number that is none", scaled({ scale_by: Number.NaN }), ["WrongKind 2.scale_by: NaN for FLOAT"]],
    ["text for a switch", scaled({ sharpen: "yes" }), ['WrongKind 2.sharpen: "yes" for BOOLEAN']],
    [
      "an object for a choice",
      scaled({ upscale_method: { pick: "area" } }),
      ['WrongKind 2.upscale_method: {"pick":"area"} for COMBO']
    ],
    ["a fraction for a whole number", changed("3", { steps: 2.5 }), ["NotInteger 3.steps: 2.5"]],
    ["a number below the minimum", changed("5", { width: 8 }), ["BelowMin 5.width: 8 < 16"]],
    ["a number above the maximum", changed("3", { denoise: 1.5 }), ["AboveMax 3.denoise: 1.5 > 1"]],
    [
      "a choice near one that it has",
      changed("3", { sampler_name: "eulr" }),
      ["UnknownChoice 3.sampler_name: eulr, near euler"]
    ],
    [
      "a choice near none",
      changed("3", { scheduler: "linear" }),
      ["UnknownChoice 3.scheduler: linear, of normal, karras"]
    ],
    [
      "one of several choices",
      scaled({ upscale_method: { __value__: ["area", "cubic"] } }),
      ["UnknownChoice 2.upscale_method: cubic, of nearest-exact, bilinear, area"]
    ],
    [
      "what is no choice, among several",
      scaled({ upscale_method: { __value__: ["area", null] } }),
      ["WrongKind 2.upscale_method: null for COMBO"]
    ],
    [
      "each list that is no link",
      changed("8", { samples: ["3"], vae: ["4", "2"] }),
      ["MalformedLink 8.samples", "MalformedLink 8.vae"]
    ],
    // ComfyUI unwraps it, takes it as a value, and follows it as a link when it runs the node.
    [
      "a list value of one text and one number, whatever node it names",
      changed("8", { samples: { __value__: ["cat", 2] }, vae: { __value__: ["4", 2] } }),
      ["MalformedLink 8.samples", "MalformedLink 8.vae"]
    ],
    [
      "one as what the input does not take, if it is for a value",
      { "1": node("Values", { ...Record.map(Values.inputs, () => ({ __value__: ["auto", 512] })) }) },
      [
        'WrongKind 1.whole: ["auto",512] for INT',
        'WrongKind 1.number: ["auto",512] for FLOAT',
        'WrongKind 1.text: ["auto",512] for STRING',
        'WrongKind 1.flag: ["auto",512] for BOOLEAN',
        "MalformedLink 1.size",
        "MalformedLink 1.list",
        "MalformedLink 1.unread"
      ]
    ],
    // ComfyUI checks no such input, but follows its link when it runs the node.
    [
      "a link to no node on an input that the class does not declare",
      changed("8", { extra: ["cat", 2] }),
      ["MissingSource 8.extra: cat"]
    ],
    ["a link to a node that is not there", changed("9", { images: ["99", 0] }), ["MissingSource 9.images: 99"]],
    [
      "a link to an output that is not there, of a node with one, with several and with none",
      {
        ...changed("9", { images: ["8", 1] }),
        "10": node("SaveImage", { images: ["4", 3], filename_prefix: "a" }),
        "11": node("SaveImage", { images: ["9", 0], filename_prefix: "a" })
      },
      [
        "MissingOutput 9.images: 1 of the 1 of 8 (VAEDecode)",
        "MissingOutput 10.images: 3 of the 3 of 4 (CheckpointLoaderSimple)",
        "MissingOutput 11.images: 0 of the 0 of 9 (SaveImage)"
      ]
    ],
    [
      "a link of another type, to a link and to a value",
      changed("3", { model: ["4", 1], steps: ["4", 0] }),
      ["TypeMismatch 3.model: CLIP of 4.1 for MODEL", "TypeMismatch 3.steps: MODEL of 4.0 for INT"]
    ],
    [
      "a link of a type that is neither of two",
      {
        ...reading("ExampleDynamic", { either: ["1", 0], anything: 1 }),
        "3": node("ExampleDynamic", { either: ["2", 0], anything: ["2", 0] })
      },
      ["TypeMismatch 3.either: COMBO of 2.0 for IMAGE,MASK"]
    ],
    [
      "a link of another type to one of text, and one to no node, whatever the input takes",
      reading("Unread", { any: ["9", 0], number: 1, text: ["1", 0] }),
      ["MissingSource 2.any: 9", "TypeMismatch 2.text: IMAGE of 1.0 for STRING"]
    ],
    [
      "nodes that feed each other or themselves",
      {
        "1": node("Unread", { any: ["2", 0], number: 1, text: 1 }),
        "2": node("Unread", { any: ["1", 0], number: 1, text: 1 }),
        "3": node("Unread", { any: ["3", 0], number: 1, text: 1 })
      },
      ["Loop 1, 2", "Loop 3"]
    ],
    [
      "fewer copies than an Autogrow asks for, and each that is wrong",
      reading("BatchImagesNode", { "images.image1": ["1", 0], "images.image2": ["1", 1] }),
      ["TooFewCopies 2.images: images.image0 of 2", "TypeMismatch 2.images.image2: MASK of 1.1 for IMAGE"]
    ],
    [
      "copies that are undefined, as left out",
      reading("BatchImagesNode", { "images.image0": undefined, "images.image1": undefined }),
      ["TooFewCopies 2.images: images.image0, images.image1 of 2"]
    ],
    [
      "an option's input out of range",
      saving({ format: "avif", "format.crf": 99, "format.save_mode": "still images" }),
      ["AboveMax 2.format.crf: 99 > 63"]
    ],
    [
      "an option's inputs left out",
      saving({ format: "avif" }),
      ["MissingInput 2.format.crf", "MissingInput 2.format.save_mode"]
    ],
    [
      "an option there is none of, and nothing about what it would add",
      saving({ format: "gif", "format.crf": 99 }),
      ["UnknownOption 2.format: gif, of png, exr, avif"]
    ],
    ["a link for an option", saving({ format: ["1", 0] }), ['WrongKind 2.format: ["1",0] for COMFY_DYNAMICCOMBO_V3']],
    ["an option left out", saving({}), ["MissingInput 2.format"]],
    ["too few rows", withLoras({}), ["TooFewRows 2.loras: 0 < 1"]],
    [
      "rows that are undefined, as left out",
      withLoras({ "loras.0.lora_name": undefined, "loras.x": undefined }),
      ["TooFewRows 2.loras: 0 < 1"]
    ],
    [
      "too few rows, of one field, and a name that is not that field's",
      { "1": node("Frames", { "frames.0.seconds": 1, "frames.0.second": 1 }) },
      ["UnknownRowInput 1.frames.0.second: frames has seconds", "TooFewRows 1.frames: 1 < 3"]
    ],
    [
      "the first row past the last",
      withLoras({ ...lora, "loras.20.lora_name": "b.safetensors" }),
      ["TooManyRows 2.loras: row 20 of 20"]
    ],
    [
      "the highest of the rows past the last, and nothing else about them",
      withLoras({ ...lora, "loras.25.strength": 900, "loras.21.lora_name": "b.safetensors" }),
      ["TooManyRows 2.loras: row 25 of 20"]
    ],
    [
      "a row without a field that it needs",
      withLoras({ ...lora, "loras.2.strength": 0.5 }),
      ["MissingInput 2.loras.2.lora_name"]
    ],
    [
      "a value in a row out of range",
      withLoras({ ...lora, "loras.0.strength": 200 }),
      ["AboveMax 2.loras.0.strength: 200 > 100"]
    ],
    [
      "each name that is no row's field",
      withLoras({ ...lora, "loras.0.strenght": 1, "loras.01.strength": 1, "loras.x": 1 }),
      [
        "UnknownRowInput 2.loras.0.strenght: loras has lora_name, strength",
        "UnknownRowInput 2.loras.01.strength: loras has lora_name, strength",
        "UnknownRowInput 2.loras.x: loras has lora_name, strength"
      ]
    ],
    [
      "every problem at once, node by node",
      { "1": node("Nothing"), ...changed("3", { model: ["4", 1], sampler_name: "eulr" }) },
      [
        "UnknownNodeClass 1: Nothing",
        "TypeMismatch 3.model: CLIP of 4.1 for MODEL",
        "UnknownChoice 3.sampler_name: eulr, near euler"
      ]
    ]
  ])("reports %s", (_what, workflow, problems) => {
    assert.deepStrictEqual(problemsOf(workflow), problems)
  })

  it("gives each as data too, for code that does something about it", () => {
    assert.deepStrictEqual(Graph.validate(changed("3", { denoise: 1.5, scheduler: "linear" }), classes), [
      Problem.cases.UnknownChoice.make({
        nodeId: "3",
        classType: "KSampler",
        input: "scheduler",
        value: "linear",
        choices: WorkflowProblem.Choices.cases.All.make({ choices: ["normal", "karras"] })
      }),
      Problem.cases.AboveMax.make({ nodeId: "3", classType: "KSampler", input: "denoise", value: 1.5, max: 1 })
    ])
  })
})
