/**
 * What `Graph.validate` finds wrong with a workflow, in the sentences that
 * `WorkflowProblem.describe` gives a caller. `test/recorded/GalleryProblems.test.ts`
 * compares it with what a real ComfyUI refused.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Predicate, Record, String } from "effect"
import { Graph } from "../../src/graph/index.ts"
import { WorkflowProblem } from "../../src/workflow/index.ts"
import * as Nodes from "../fixtures/nodes.ts"
import { BatchImages, LoadLoras, References, Remesh, SaveImageAdvanced } from "./dynamicClasses.ts"
import { saved, type Workflow } from "./workflows.ts"

const Problem = WorkflowProblem.WorkflowProblem

type Inputs = Readonly<Record<string, unknown>>

const Unread = Graph.node("Unread", {
  inputs: { any: Graph.opaque("ANY"), number: Graph.opaque("INT"), text: Graph.link("STRING") },
  outputs: [["IMAGE", "IMAGE"]]
})

// A choice of none, one and more than a sentence lists.
const Pick = Graph.node("Pick", {
  inputs: {
    none: Graph.combo([]),
    one: Graph.combo(["only"]),
    many: Graph.combo(Array.makeBy(11, (index) => `mode ${index}`))
  },
  outputs: []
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
  Pick,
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

// How the sentences of some problems end.
const left =
  "which it neither links nor gives a value. Link it to another node's output or give it a value. If only the editor fills it, as with a 3D viewer's state, export the workflow from there with File > Export (API)."
const retype = "Link it to an output of a type it takes."
const noLink =
  'holds a list that is not a link, and ComfyUI can read it as one. A link is the id of a node and the number of one of its outputs, such as ["4", 0]. A list value is sent as { "__value__": [...] }, but for one text and one number, which ComfyUI reads as a link even there: write that number as text.'
const noField =
  "which names no field of a row of loras: a row's fields are loras.<row>.<field>, with <row> a number from 0 written without leading zeros and <field> one of lora_name or strength."

const problemsOf = (workflow: Workflow) =>
  Array.map(Graph.validate(workflow, classes), (problem) => WorkflowProblem.describe(problem))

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
    [
      "a class near one by its name",
      { "1": node("KSamplr") },
      ['Node 1 is a KSamplr, which the server does not have. Did you mean "KSampler"?']
    ],
    [
      "a class near one by its title",
      { "1": node("LoadCheckpoint") },
      ['Node 1 is a LoadCheckpoint, which the server does not have. Did you mean "CheckpointLoaderSimple"?']
    ],
    [
      "a class near none, and nothing about the links from it",
      { ...saved, "4": node("Mystery") },
      [
        "Node 4 is a Mystery, which the server does not have. Install the custom node that provides it, or remove node 4. If it is installed, ComfyUI's log says why it does not work, or the classes that comfy codegen wrote are older than it."
      ]
    ],
    [
      "a required input left out, whatever its default",
      changed("3", { steps: undefined }),
      [`Node 3 (KSampler) requires steps, ${left}`]
    ],
    [
      "a number for text",
      changed("6", { text: 5 }),
      ["Node 6 (CLIPTextEncode)'s text is 5, but takes text (STRING). Give it that."]
    ],
    [
      "text for a whole number",
      changed("3", { steps: "20" }),
      [`Node 3 (KSampler)'s steps is "20", but takes a whole number (INT). Give it one in decimal digits, not as text.`]
    ],
    [
      "text for a number",
      scaled({ scale_by: "2" }),
      [
        `Node 2 (ImageScaleBy)'s scale_by is "2", but takes a number (FLOAT). Give it one in decimal digits, not as text.`
      ]
    ],
    [
      "a number that is none",
      scaled({ scale_by: Number.NaN }),
      ["Node 2 (ImageScaleBy)'s scale_by is NaN, but takes a number (FLOAT). Give it that."]
    ],
    [
      "text for a switch",
      scaled({ sharpen: "yes" }),
      [`Node 2 (ImageScaleBy)'s sharpen is "yes", but takes true or false (BOOLEAN). Give it that.`]
    ],
    [
      "an object for a choice",
      scaled({ upscale_method: { pick: "area" } }),
      [`Node 2 (ImageScaleBy)'s upscale_method is {"pick":"area"}, but takes one of its choices (COMBO). Give it that.`]
    ],
    [
      "a fraction for a whole number",
      changed("3", { steps: 2.5 }),
      ["Node 3 (KSampler)'s steps is 2.5, but takes a whole number: ComfyUI would cut it to 2. Give it a whole number."]
    ],
    [
      "a number below the minimum",
      changed("5", { width: 8 }),
      ["Node 5 (EmptyLatentImage)'s width is 8, below its minimum of 16. Give it 16 or more."]
    ],
    [
      "a number above the maximum",
      changed("3", { denoise: 1.5 }),
      ["Node 3 (KSampler)'s denoise is 1.5, above its maximum of 1. Give it 1 or less."]
    ],
    [
      "a choice near one that it has",
      changed("3", { sampler_name: "eulr" }),
      [`Node 3 (KSampler)'s sampler_name is "eulr", which is not one of its choices. Did you mean "euler"?`]
    ],
    [
      "a choice near none",
      changed("3", { scheduler: "linear" }),
      [`Node 3 (KSampler)'s scheduler is "linear", which is not one of its choices. Use one of "normal" or "karras".`]
    ],
    [
      "one of several choices",
      scaled({ upscale_method: { __value__: ["area", "cubic"] } }),
      [
        `Node 2 (ImageScaleBy)'s upscale_method is "cubic", which is not one of its choices. Use one of "nearest-exact", "bilinear" or "area".`
      ]
    ],
    [
      "what is no choice, among several",
      scaled({ upscale_method: { __value__: ["area", null] } }),
      [
        `Node 2 (ImageScaleBy)'s upscale_method is null, which is not one of its choices. Use one of "nearest-exact", "bilinear" or "area".`
      ]
    ],
    [
      "how many choices there are, when there are none, one or too many to list",
      { "1": node("Pick", { none: "it", one: "it", many: "it" }) },
      [
        `Node 1 (Pick)'s none is "it", which is not one of its choices. It has no choices: when they are files, such as models, the server has none.`,
        `Node 1 (Pick)'s one is "it", which is not one of its choices. Its only choice is "only".`,
        `Node 1 (Pick)'s many is "it", which is not one of its choices. None of its 11 choices is near it.`
      ]
    ],
    [
      "a long value cut short",
      scaled({ upscale_method: String.repeat("x", 300) }),
      [
        `Node 2 (ImageScaleBy)'s upscale_method is "${String.repeat("x", 199)}... (302 characters), which is not one of its choices. Use one of "nearest-exact", "bilinear" or "area".`
      ]
    ],
    [
      "each list that is no link",
      changed("8", { samples: ["3"], vae: ["4", "2"] }),
      [`Node 8 (VAEDecode)'s samples ${noLink}`, `Node 8 (VAEDecode)'s vae ${noLink}`]
    ],
    // ComfyUI unwraps it, takes it as a value, and follows it as a link when it runs the node.
    [
      "a list value of one text and one number, whatever node it names",
      changed("8", { samples: { __value__: ["cat", 2] }, vae: { __value__: ["4", 2] } }),
      [`Node 8 (VAEDecode)'s samples ${noLink}`, `Node 8 (VAEDecode)'s vae ${noLink}`]
    ],
    [
      "one as what the input does not take, if it is for a value",
      { "1": node("Values", { ...Record.map(Values.inputs, () => ({ __value__: ["auto", 512] })) }) },
      [
        `Node 1 (Values)'s whole is ["auto",512], but takes a whole number (INT). Give it that.`,
        `Node 1 (Values)'s number is ["auto",512], but takes a number (FLOAT). Give it that.`,
        `Node 1 (Values)'s text is ["auto",512], but takes text (STRING). Give it that.`,
        `Node 1 (Values)'s flag is ["auto",512], but takes true or false (BOOLEAN). Give it that.`,
        `Node 1 (Values)'s size ${noLink}`,
        `Node 1 (Values)'s list ${noLink}`,
        `Node 1 (Values)'s unread ${noLink}`
      ]
    ],
    // ComfyUI checks no such input, but follows its link when it runs the node.
    [
      "a link to no node on an input that the class does not declare",
      changed("8", { extra: ["cat", 2] }),
      [
        "Node 8 (VAEDecode)'s extra is linked to node cat, which the workflow does not have. Link it to a node that is there."
      ]
    ],
    [
      "a link to a node that is not there",
      changed("9", { images: ["99", 0] }),
      [
        "Node 9 (SaveImage)'s images is linked to node 99, which the workflow does not have. Link it to a node that is there."
      ]
    ],
    [
      "a link to an output that is not there, of a node with one, with several and with none",
      {
        ...changed("9", { images: ["8", 1] }),
        "10": node("SaveImage", { images: ["4", 3], filename_prefix: "a" }),
        "11": node("SaveImage", { images: ["9", 0], filename_prefix: "a" })
      },
      [
        "Node 9 (SaveImage)'s images is linked to output 1 of node 8 (VAEDecode), which has only output 0. Link it to an output that is there.",
        "Node 10 (SaveImage)'s images is linked to output 3 of node 4 (CheckpointLoaderSimple), which has outputs 0 to 2. Link it to an output that is there.",
        "Node 11 (SaveImage)'s images is linked to output 0 of node 9 (SaveImage), which has no outputs. Link it to an output that is there."
      ]
    ],
    [
      "a link of another type, to a link and to a value",
      changed("3", { model: ["4", 1], steps: ["4", 0] }),
      [
        `Node 3 (KSampler)'s model takes MODEL, but is linked to output 1 of node 4 (CheckpointLoaderSimple), which gives CLIP. ${retype}`,
        `Node 3 (KSampler)'s steps takes INT, but is linked to output 0 of node 4 (CheckpointLoaderSimple), which gives MODEL. ${retype}`
      ]
    ],
    [
      "a link of a type that is neither of two",
      {
        ...reading("ExampleDynamic", { either: ["1", 0], anything: 1 }),
        "3": node("ExampleDynamic", { either: ["2", 0], anything: ["2", 0] })
      },
      [
        `Node 3 (ExampleDynamic)'s either takes IMAGE,MASK, but is linked to output 0 of node 2 (ExampleDynamic), which gives COMBO. ${retype}`
      ]
    ],
    [
      "a link of another type to one of text, and one to no node, whatever the input takes",
      reading("Unread", { any: ["9", 0], number: 1, text: ["1", 0] }),
      [
        "Node 2 (Unread)'s any is linked to node 9, which the workflow does not have. Link it to a node that is there.",
        `Node 2 (Unread)'s text takes STRING, but is linked to output 0 of node 1 (LoadImage), which gives IMAGE. ${retype}`
      ]
    ],
    [
      "nodes that feed each other or themselves",
      {
        "1": node("Unread", { any: ["2", 0], number: 1, text: 1 }),
        "2": node("Unread", { any: ["1", 0], number: 1, text: 1 }),
        "3": node("Unread", { any: ["3", 0], number: 1, text: 1 })
      },
      [
        "Nodes 1, 2 feed each other in a loop, which ComfyUI cannot run. Remove one of the links.",
        "Node 3 feeds itself in a loop, which ComfyUI cannot run. Remove one of the links."
      ]
    ],
    [
      "fewer copies than an Autogrow asks for, and each that is wrong",
      reading("BatchImagesNode", { "images.image1": ["1", 0], "images.image2": ["1", 1] }),
      [
        "Node 2 (BatchImagesNode)'s images takes at least 2 inputs, and images.image0 is missing. Link or set it.",
        `Node 2 (BatchImagesNode)'s images.image2 takes IMAGE, but is linked to output 1 of node 1 (LoadImage), which gives MASK. ${retype}`
      ]
    ],
    [
      "copies that are undefined, as left out",
      reading("BatchImagesNode", { "images.image0": undefined, "images.image1": undefined }),
      [
        "Node 2 (BatchImagesNode)'s images takes at least 2 inputs, and images.image0 and images.image1 are missing. Link or set them."
      ]
    ],
    [
      "an option's input out of range",
      saving({ format: "avif", "format.crf": 99, "format.save_mode": "still images" }),
      ["Node 2 (SaveImageAdvanced)'s format.crf is 99, above its maximum of 63. Give it 63 or less."]
    ],
    [
      "an option's inputs left out",
      saving({ format: "avif" }),
      [
        `Node 2 (SaveImageAdvanced) requires format.crf, ${left}`,
        `Node 2 (SaveImageAdvanced) requires format.save_mode, ${left}`
      ]
    ],
    [
      "an option there is none of, and nothing about what it would add",
      saving({ format: "gif", "format.crf": 99 }),
      [
        `Node 2 (SaveImageAdvanced)'s format is "gif", which is not one of its options. Use one of "png", "exr" or "avif".`
      ]
    ],
    [
      "a link for an option",
      saving({ format: ["1", 0] }),
      [
        "Node 2 (SaveImageAdvanced)'s format is a link to node 1, but takes the key of one of its options (COMFY_DYNAMICCOMBO_V3). Give it that."
      ]
    ],
    ["an option left out", saving({}), [`Node 2 (SaveImageAdvanced) requires format, ${left}`]],
    ["too few rows", withLoras({}), ["Node 2 (LoadLoraModel)'s loras has 0 rows, but takes at least 1. Add a row."]],
    [
      "rows that are undefined, as left out",
      withLoras({ "loras.0.lora_name": undefined, "loras.x": undefined }),
      ["Node 2 (LoadLoraModel)'s loras has 0 rows, but takes at least 1. Add a row."]
    ],
    [
      "too few rows, of one field, and a name that is not that field's",
      { "1": node("Frames", { "frames.0.seconds": 1, "frames.0.second": 1 }) },
      [
        "Node 1 (Frames) sets frames.0.second, which names no field of a row of frames: a row's fields are frames.<row>.<field>, with <row> a number from 0 written without leading zeros and <field> seconds.",
        "Node 1 (Frames)'s frames has 1 row, but takes at least 3. Add rows."
      ]
    ],
    [
      "the first row past the last",
      withLoras({ ...lora, "loras.20.lora_name": "b.safetensors" }),
      [
        "Node 2 (LoadLoraModel)'s loras has a row numbered 20, but takes at most 20 rows, numbered 0 to 19. Remove the rows past 19."
      ]
    ],
    [
      "the highest of the rows past the last, and nothing else about them",
      withLoras({ ...lora, "loras.25.strength": 900, "loras.21.lora_name": "b.safetensors" }),
      [
        "Node 2 (LoadLoraModel)'s loras has a row numbered 25, but takes at most 20 rows, numbered 0 to 19. Remove the rows past 19."
      ]
    ],
    [
      "a row without a field that it needs",
      withLoras({ ...lora, "loras.2.strength": 0.5 }),
      [`Node 2 (LoadLoraModel) requires loras.2.lora_name, ${left}`]
    ],
    [
      "a value in a row out of range",
      withLoras({ ...lora, "loras.0.strength": 200 }),
      ["Node 2 (LoadLoraModel)'s loras.0.strength is 200, above its maximum of 100. Give it 100 or less."]
    ],
    [
      "each name that is no row's field",
      withLoras({ ...lora, "loras.0.strenght": 1, "loras.01.strength": 1, "loras.x": 1 }),
      [
        `Node 2 (LoadLoraModel) sets loras.0.strenght, ${noField}`,
        `Node 2 (LoadLoraModel) sets loras.01.strength, ${noField}`,
        `Node 2 (LoadLoraModel) sets loras.x, ${noField}`
      ]
    ],
    [
      "every problem at once, node by node",
      { "1": node("Nothing"), ...changed("3", { model: ["4", 1], sampler_name: "eulr" }) },
      [
        "Node 1 is a Nothing, which the server does not have. Install the custom node that provides it, or remove node 1. If it is installed, ComfyUI's log says why it does not work, or the classes that comfy codegen wrote are older than it.",
        `Node 3 (KSampler)'s model takes MODEL, but is linked to output 1 of node 4 (CheckpointLoaderSimple), which gives CLIP. ${retype}`,
        `Node 3 (KSampler)'s sampler_name is "eulr", which is not one of its choices. Did you mean "euler"?`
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
