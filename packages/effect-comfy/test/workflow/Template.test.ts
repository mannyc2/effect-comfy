/**
 * Templates: what of a workflow is checked, what its inputs answer to, and what
 * setting them gives. Workflows are small, and use the samples' classes or ones
 * made up for the form of input a test is about.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Formatter, Option, Random, Record, Redacted, Result, Schema, String } from "effect"
import { Samples } from "../../src/testing/index.ts"
import { type ApiWorkflow, NodeSpec, Template } from "../../src/workflow/index.ts"
import { brief, load, node, problemsOf, save, scale } from "../templates.ts"

const { txt2img, upscale } = Samples
const { Choices, Problem } = Template

type Workflow = ApiWorkflow.ApiWorkflow
type Inputs = Readonly<Record<string, unknown>>

// A class that shows what it is given, with these inputs.
const showing = (input: { readonly required?: Inputs; readonly optional?: Inputs }) => ({
  input,
  output: [],
  output_node: true
})

const seed = ["INT", { min: 0, max: 2 ** 32, control_after_generate: true }]
const codec = [
  "COMFY_DYNAMICCOMBO_V3",
  { options: [{ key: "h264", inputs: { optional: { crf: ["INT", { max: 51 }] } } }] }
]

// The samples' classes, and one for each form of input they have none of.
const specs = Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)({
  ...Samples.objectInfo,
  ...Record.map<string, object, object>(
    {
      Any: showing({ required: { source: ["*", {}] } }),
      // PrimitiveInt as ComfyUI 0.46.4 defines it (its range, ±(2^63 - 1), as
      // JSON reads it): its value's control widget starts at `fixed`.
      PrimitiveInt: {
        input: { required: { value: ["INT", { min: -(2 ** 63), max: 2 ** 63, control_after_generate: "fixed" }] } },
        output: ["INT"]
      },
      PrimitiveString: { input: { required: { value: ["STRING", {}] } }, output: ["STRING"] },
      // Its definition has no upload option, though the files are of the input folder.
      LoadLatent: { input: { required: { latent: [["a.latent"]] } }, output: ["LATENT"] },
      Seeded: showing({ required: { seed }, optional: { noise_seed: seed } }),
      Named: showing({
        required: { text: ["STRING", {}] },
        optional: { constructor: ["STRING", {}], toString: ["INT", {}] }
      }),
      // Up to three weights, the first required, as ComfyUI writes an Autogrow of widgets.
      Mix: showing({
        required: {
          weights: [
            "COMFY_AUTOGROW_V3",
            {
              template: {
                input: { required: { weight: ["FLOAT", { min: 0, max: 1, forceInput: true }] } },
                prefix: "weight",
                min: 1,
                max: 3
              }
            }
          ]
        }
      }),
      // BatchImagesNode's images.
      Batch: showing({
        required: {
          images: [
            "COMFY_AUTOGROW_V3",
            { template: { input: { required: { image: ["IMAGE", {}] } }, prefix: "image", min: 2, max: 50 } }
          ]
        }
      }),
      Pick: showing({
        required: {
          mode: [
            "COMFY_DYNAMICCOMBO_V3",
            {
              options: [
                { key: "fast", inputs: { required: { steps: ["INT", { min: 1 }], seed } } },
                { key: "encode", inputs: { required: { codec } } },
                { key: "plain", inputs: {} }
              ]
            }
          ]
        },
        optional: { extra: codec }
      }),
      Loras: showing({
        required: {
          loras: [
            "COMFY_DYNAMICGROUP_V3",
            {
              min: 1,
              template: {
                required: {
                  name: ["COMBO", { options: ["a.safetensors", "b.safetensors"] }],
                  strength: ["FLOAT", { min: -10, max: 10 }]
                },
                optional: { codec }
              }
            }
          ]
        }
      }),
      Labels: showing({
        required: { items: ["COMFY_DYNAMICGROUP_V3", { min: 0, template: { required: { label: ["STRING", {}] } } }] }
      }),
      // ComfyUI 0.48.0's canvas for boxes without its picture and size, a node
      // that reads what is on it, and one that writes a list as text.
      CreateBoundingBoxes: {
        input: {
          required: { editor_state: ["BOUNDING_BOXES", { default: [], socketless: false }] },
          optional: {
            bboxes: ["BOUNDING_BOX,ARRAY,STRING", {}],
            last_incoming: ["BOUNDING_BOXES", { default: [], socketless: true }]
          }
        },
        output: ["IMAGE", "BOUNDING_BOX", "ARRAY"]
      },
      Layout: showing({
        required: { element: ["ARRAY", {}] },
        optional: { color_palette: ["COLORS", { default: [] }] }
      }),
      ConvertArrayToString: { input: { required: { array: ["ARRAY", {}] } }, output: ["STRING"] },
      // An input whose definition is none.
      Odd: showing({ optional: { odd: 42 } }),
      Pair: showing({
        required: { items: ["COMFY_DYNAMICGROUP_V3", { min: 2, template: { required: { label: ["STRING", {}] } } }] }
      })
    },
    (definition, name) => ({ name, ...definition })
  )
}).pipe(
  Effect.map((definitions) => NodeSpec.fromObjectInfo(definitions)),
  Effect.orDie
)

const make = (workflow: Workflow, settings?: Template.Settings, options?: Template.MakeOptions) =>
  Effect.flatMap(specs, (all) => Template.make(workflow, all, settings, options))

const params = (given: NonNullable<Template.Settings["params"]>): Template.Settings => ({ params: given })

// A list as a prompt holds one, which ComfyUI takes for a link all the same.
const likeLink = { __value__: ["1", 0] }

const parameterAt = (template: Template.Template, address: string) =>
  Array.findFirst(template.parameters, (parameter) => parameter.address === address).pipe(
    Option.getOrElse(() => assert.fail(`no parameter ${address}`))
  )

const addressesOf = ({ parameters }: Template.Template) => Array.map(parameters, ({ address }) => address)

const inputsOf = (workflow: Readonly<Record<string, ApiWorkflow.ApiNode>>, nodeId: string) =>
  workflow[nodeId]?.inputs ?? assert.fail(`no node ${nodeId}`)

// `workflow` with these inputs set, by node.
const withInputs = (
  workflow: Readonly<Record<string, ApiWorkflow.ApiNode>>,
  changes: Readonly<Record<string, Inputs>>
) => Record.map(workflow, (each, nodeId) => ({ ...each, inputs: { ...each.inputs, ...changes[nodeId] } }))

// A workflow of the one node, which is an output node.
const alone = (classType: string, inputs: Inputs): Workflow => ({ "1": node(classType, inputs) })

// A latent loaded from a file, and shown.
const latent = (file: string) => ({
  "1": node("LoadLatent", { latent: file }),
  "2": node("Any", { source: ["1", 0] })
})

// txt2img, with other inputs of its sampler.
const sampling = (inputs: Inputs): Workflow => ({
  ...txt2img,
  "3": node("KSampler", {
    seed: 7,
    steps: 20,
    cfg: 8,
    sampler_name: "euler",
    scheduler: "normal",
    denoise: 1,
    model: ["4", 0],
    positive: ["6", 0],
    negative: ["7", 0],
    latent_image: ["5", 0],
    ...inputs
  })
})

// -----------------------------------------------------------------------------
// Making a template
// -----------------------------------------------------------------------------

describe("Template.make", () => {
  it.effect("lists every input that takes a value, and the output nodes", () =>
    Effect.gen(function* () {
      const template = yield* make(txt2img)
      assert.deepStrictEqual(addressesOf(template), [
        "3.seed",
        "3.steps",
        "3.cfg",
        "3.sampler_name",
        "3.scheduler",
        "3.denoise",
        "4.ckpt_name",
        "5.width",
        "5.height",
        "5.batch_size",
        "6.text",
        "7.text",
        "9.filename_prefix"
      ])
      const text = parameterAt(template, "6.text")
      assert.deepStrictEqual([text.names, text.required, text.value], [["Positive.text"], true, "a cat in a hat"])
      assert.deepStrictEqual(template.outputs, [{ nodeId: "9", classType: "SaveImage", title: "Save Image" }])
    })
  )

  it.effect("lists the optional inputs the workflow leaves out, without a value", () =>
    Effect.gen(function* () {
      const sharpen = parameterAt(yield* make(upscale), "2.sharpen")
      assert.deepStrictEqual([sharpen.required, sharpen.value], [false, undefined])
      const named = yield* make(alone("Named", { text: "a" }))
      assert.deepStrictEqual(
        Array.map(["1.constructor", "1.toString"], (address) => parameterAt(named, address).value),
        [undefined, undefined]
      )
    })
  )

  it.effect.each<readonly [what: string, workflow: Workflow, problems: ReadonlyArray<string>]>([
    ["nothing in one that runs", upscale, []],
    [
      "every problem at once",
      {
        ...txt2img,
        "4": node("CheckpointLoaderSimple", { ckpt_name: "missing.safetensors" }),
        "5": node("EmptyLatentImage", { height: 512, batch_size: 1, widht: 640 }),
        "10": node("UpscaleModelLoader", { model_name: "4x.pth" }),
        "11": "not a node"
      },
      [
        "MalformedNode 11",
        "UnknownNodeClass 10: UpscaleModelLoader",
        "UnknownInput 5.widht, near width",
        "UnknownChoice 4.ckpt_name (4.ckpt_name): missing.safetensors, of sd_xl_base_1.0.safetensors, v1-5-pruned-emaonly.safetensors"
      ]
    ],
    ["the editor's format", { nodes: [], links: [], version: 0.4 }, ["EditorFormat"]],
    ["the editor's format without links", { nodes: [] }, ["EditorFormat"]],

    ["an empty workflow", {}, ["NoOutputNode"]],
    ["one that saves nothing", { "1": load("cat.png"), "2": scale({ image: ["1", 0] }) }, ["NoOutputNode"]],
    [
      "a class it lacks, which may be the output node",
      { "1": load("cat.png"), "2": node("SaveImageWebsocket", { images: ["1", 0] }) },
      ["UnknownNodeClass 2: SaveImageWebsocket"]
    ],
    [
      "an entry that is no node, which may be the output node",
      { "1": load("cat.png"), "2": { class_type: "SaveImage", inputs: "images" } },
      ["MalformedNode 2"]
    ],

    // ComfyUI reads every list as a link, of the id of a node and the number of an output.
    ...Array.map(
      [
        [1, 0],
        ["1", 0.5],
        ["1", -1],
        ["1", 0, 1],
        // It unwraps a list value before it looks for links, but after it checked them.
        { __value__: ["1", 0] },
        { __value__: ["cat", 2.5] },
        { __value__: ["cat", true] }
      ],
      (link) =>
        [
          `a list that is no link, ${Formatter.format(link)}`,
          { "1": load("cat.png"), "2": save(link) },
          ["MalformedLink 2.images"]
        ] as const
    ),
    [
      "such a list value once, whatever the input takes",
      {
        "1": node("CreateBoundingBoxes", { editor_state: likeLink, last_incoming: likeLink }),
        "2": scale({ image: ["1", 0], scale_by: likeLink }),
        "3": node("Pick", { mode: likeLink }),
        "4": save(["2", 0]),
        "5": node("Odd", { odd: likeLink })
      },
      [
        'BadValue 3.mode (3.mode): Expected "fast" | "encode" | "plain"',
        "MalformedLink 1.editor_state",
        "MalformedLink 1.last_incoming",
        "MalformedLink 5.odd",
        "BadValue 2.scale_by (2.scale_by): Expected number"
      ]
    ],
    ["a link to no node", { "1": save(["9", 0]) }, ["MissingSource 1.images: 9"]],
    [
      "a link to an output the source lacks",
      { "1": load("cat.png"), "2": save(["1", 2]) },
      ["MissingOutput 2.images: 2 of the 2 of 1 (LoadImage)"]
    ],
    [
      "nodes that feed each other, and one that feeds itself",
      {
        "2": scale({ image: ["3", 0] }),
        "3": scale({ image: ["2", 0] }),
        "4": scale({ image: ["4", 0] }),
        "5": save(["3", 0]),
        "6": save(["4", 0])
      },
      ["Loop 2, 3", "Loop 4"]
    ],

    // ComfyUI runs the output nodes that miss no link, and reports the others in its answer.
    [
      "no link left out while another output node has all of its own",
      { "1": load("cat.png"), "2": save(["1", 0]), "3": scale({}), "4": save(["3", 0]) },
      []
    ],
    // It runs a node without its DynamicCombo, which has a default for it (`SaveVideo` for `format.codec`) or fails.
    [
      "no option left out when another output node has all of its own",
      {
        "1": load("cat.png"),
        "2": save(["1", 0]),
        "3": node("Pick", { extra: undefined }),
        "4": node("Pick", { mode: "encode" })
      },
      []
    ],
    [
      "each option left out when every output node misses one",
      { "3": node("Pick", { extra: undefined }), "4": node("Pick", { mode: "encode" }) },
      ["MissingInput 3.mode", "MissingInput 4.mode.codec"]
    ],
    ["no option that is linked", { "1": load("cat.png"), "3": node("Pick", { mode: ["1", 0] }) }, []],
    [
      "each link left out when every output node misses one",
      { "2": save(undefined), "3": scale({}), "4": save(["3", 0]) },
      ["MissingInput 2.images", "MissingInput 3.image"]
    ],
    [
      "a link left out beside an output node with a link to no node",
      { "1": save(undefined), "2": save(["9", 0]) },
      ["MissingSource 2.images: 9", "MissingInput 1.images"]
    ],
    [
      "a link left out beside an output node with a list that is no link",
      { "1": save(undefined), "2": save([1, 0]) },
      ["MalformedLink 2.images", "MissingInput 1.images"]
    ],
    [
      "a link left out beside an output node with a link to an output that is not there",
      { "1": save(undefined), "2": save(["3", 5]), "3": load("cat.png") },
      ["MissingOutput 2.images: 5 of the 2 of 3 (LoadImage)", "MissingInput 1.images"]
    ],
    [
      "a link left out beside an output node that reads a loop",
      { "1": save(undefined), "2": save(["3", 0]), "3": scale({ image: ["3", 0] }) },
      ["MissingInput 1.images", "Loop 3"]
    ],
    [
      "a link left out beside an output node that reads a class it lacks",
      { "1": save(undefined), "2": save(["3", 0]), "3": node("CustomImage") },
      ["UnknownNodeClass 3: CustomImage", "MissingInput 1.images"]
    ],

    // A custom node can add widgets in the editor, and take inputs of any name.
    [
      "no input its class does not declare that is no misspelling",
      {
        "1": node("LoadImage", {
          image: "cat.png",
          upload: "image",
          "Open in editor": null,
          image_2: "cat.png",
          // ComfyUI passes over it, whatever it looks like.
          ratio: { __value__: ["16:9", 1.5] }
        }),
        "2": save(["1", 0])
      },
      []
    ],
    [
      "no list that ComfyUI takes for a link where it reads only an input's copies or rows",
      {
        "1": load("cat.png"),
        "2": node("Batch", { "images.image0": ["1", 0], "images.image1": ["1", 0], images: likeLink }),
        "3": node("Labels", { "items.0.label": "first", items: likeLink })
      },
      []
    ],
    ["no hidden input", { "1": load("cat.png"), "2": node("SaveImage", { ...save(["1", 0]).inputs, prompt: {} }) }, []]
  ])("reports %s", ([, workflow, problems]) =>
    Effect.map(problemsOf(make(workflow)), (found) => assert.deepStrictEqual(found, problems))
  )

  // ComfyUI reads the class of every node, and what a node holds only when an
  // output node reads from it.
  it.effect.each<readonly [what: string, leftOver: Workflow, problems: ReadonlyArray<string>]>([
    ["a model it lacks", { "10": node("CheckpointLoaderSimple", { ckpt_name: "missing.safetensors" }) }, []],
    ["a value out of range", { "10": scale({ image: ["1", 0], scale_by: 100 }) }, []],
    ["a misspelled input", { "10": node("EmptyLatentImage", { widht: 640 }) }, []],
    ["links that are none", { "10": scale({ image: [1, 0] }), "11": scale({ image: ["99", 0] }) }, []],
    ["a list value it takes for a link", { "10": scale({ image: likeLink }) }, []],
    ["links left out, or to no such output", { "10": scale({}), "11": scale({ image: ["1", 7] }) }, []],
    ["a loop", { "10": scale({ image: ["10", 0] }) }, []],
    ["a class it lacks", { "10": node("UpscaleModelLoader") }, ["UnknownNodeClass 10: UpscaleModelLoader"]]
  ])("takes a node no output node reads from with %s as ComfyUI does", ([, leftOver, problems]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* problemsOf(make({ ...upscale, ...leftOver })), problems)
      const branch = { ...Record.map(leftOver, (each) => each), "12": save(["10", 0], "Other") }
      assert.isNotEmpty(yield* problemsOf(make({ ...upscale, ...branch }, undefined, { outputs: ["Other"] })))
      assert.deepStrictEqual(
        yield* problemsOf(make({ ...upscale, ...branch }, undefined, { outputs: ["Big"] })),
        problems
      )
    })
  )

  it.effect.each<readonly [what: string, outputs: ReadonlyArray<string>, problems: ReadonlyArray<string>]>([
    ["the output node that has its links", ["Whole"], []],
    ["the one that misses one", ["Scaled"], ["MissingInput 3.image"]],
    ["both, as ComfyUI runs the one", ["Whole", "Scaled"], []],
    ["one that misses its option", ["Picked"], ["MissingInput 5.mode"]],
    ["one by its id", ["2"], []],
    ["none", [], ["NoOutputNode"]],
    ["one that is not there", ["Whol"], ["UnknownOutput Whol, near Whole"]]
  ])("checks a run of %s, and lists every output node", ([, outputs, problems]) =>
    Effect.gen(function* () {
      const workflow = {
        "1": load("cat.png"),
        "2": save(["1", 0], "Whole"),
        "3": scale({}),
        "4": save(["3", 0], "Scaled"),
        "5": node("Pick", {}, "Picked")
      }
      assert.deepStrictEqual(yield* problemsOf(make(workflow, undefined, { outputs })), problems)
      if (Array.isReadonlyArrayEmpty(problems)) {
        const template = yield* make(workflow, undefined, { outputs })
        assert.deepStrictEqual(
          Array.map(template.outputs, ({ nodeId }) => nodeId),
          ["2", "4", "5"]
        )
      }
    })
  )

  it.effect("reports an output name that means none only once every class is known, with the values", () =>
    Effect.gen(function* () {
      const workflow = { "1": load("fish.png"), "2": save(["1", 0], "Whole"), "3": save(["1", 0], "Whole") }
      const outputs = ["Missing", "Whole"]
      const image = "UnknownChoice 1.image (1.image): fish.png, of cat.png, dog.png"
      assert.deepStrictEqual(yield* problemsOf(make(workflow, undefined, { outputs })), [
        "UnknownOutput Missing, near nothing",
        "AmbiguousName Whole: 2, 3",
        image
      ])
      assert.deepStrictEqual(yield* problemsOf(make({ ...workflow, "4": node("Unheard") }, undefined, { outputs })), [
        "UnknownNodeClass 4: Unheard",
        "AmbiguousName Whole: 2, 3",
        image
      ])
    })
  )

  it.effect.each<readonly [file: string, problems: number]>([
    ["cat.png", 0],
    ["pasted/image.png", 0],
    ["a\\b.png", 0],
    ["ComfyUI_00001_.png [output]", 0],
    ["x.png [temp]", 0],
    ["cat.png [input]", 0],
    ["bird.png", 1],
    ["bird.png [input]", 1]
  ])("takes %s as an image, as ComfyUI does, by what no list holds", ([file, count]) =>
    Effect.gen(function* () {
      assert.lengthOf(yield* problemsOf(make({ "1": load(file), "2": save(["1", 0]) })), count)
      const template = yield* make({ "1": load("dog.png"), "2": save(["1", 0]) })
      assert.lengthOf(yield* problemsOf(Template.apply(template, { "1.image": file })), count)
    })
  )

  it.effect("takes a latent's file so too, and a model's name from its list alone", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* problemsOf(make(latent("latents/ComfyUI_00001_.latent [output]"))), [])
      assert.lengthOf(yield* problemsOf(make(latent("b.latent"))), 1)
      const loader = node("CheckpointLoaderSimple", { ckpt_name: "xl/other.safetensors" })
      assert.lengthOf(yield* problemsOf(make({ ...txt2img, "4": loader })), 1)
    })
  )
})

// -----------------------------------------------------------------------------
// Inputs that grow
// -----------------------------------------------------------------------------

describe("the inputs a dynamic input expands into", () => {
  it.effect.each<
    readonly [what: string, classType: string, inputs: Inputs, parameters: ReadonlyArray<readonly [string, boolean]>]
  >([
    [
      "the copies of an Autogrow a node sets, and those it needs",
      "Mix",
      { "weights.weight0": 0.5, "weights.weight2": 0.25 },
      [
        ["1.weights.weight0", true],
        ["1.weights.weight2", false]
      ]
    ],
    [
      "the inputs of the option a DynamicCombo holds, but not the DynamicCombo",
      "Pick",
      { mode: "fast", "mode.steps": 4, "mode.seed": 7 },
      [
        ["1.mode.steps", true],
        ["1.mode.seed", true]
      ]
    ],
    [
      "those of a DynamicCombo in another's option",
      "Pick",
      { mode: "encode", "mode.codec": "h264", "mode.codec.crf": 23 },
      [["1.mode.codec.crf", false]]
    ],
    ["none of an option without any", "Pick", { mode: "plain" }, []],
    [
      "the rows of a DynamicGroup a node sets, though it sends no count",
      "Loras",
      {
        "loras.0.name": "a.safetensors",
        "loras.0.strength": 1,
        "loras.1.name": "b.safetensors",
        "loras.1.strength": 0.5,
        "loras.1.codec": "h264"
      },
      [
        ["1.loras.0.name", true],
        ["1.loras.0.strength", true],
        ["1.loras.1.name", true],
        ["1.loras.1.strength", true],
        ["1.loras.1.codec.crf", false]
      ]
    ],
    ["no row of one that needs none", "Labels", {}, []],
    // ComfyUI takes a group with a row left out, and ignores a count.
    [
      "only the rows of one that a node sets",
      "Labels",
      { items: 5, "items.0.label": "first", "items.2.label": "third" },
      [
        ["1.items.0.label", true],
        ["1.items.2.label", true]
      ]
    ],
    [
      "the first row of one that needs a row and has none",
      "Loras",
      {},
      [
        ["1.loras.0.name", true],
        ["1.loras.0.strength", true]
      ]
    ],
    [
      "the second row of one that needs two and has the first",
      "Pair",
      { "items.0.label": "first" },
      [
        ["1.items.0.label", true],
        ["1.items.1.label", true]
      ]
    ],
    [
      "no first row of one that needs a row and has another",
      "Loras",
      { "loras.1.name": "a.safetensors", "loras.1.strength": 1 },
      [
        ["1.loras.1.name", true],
        ["1.loras.1.strength", true]
      ]
    ],
    [
      "the rows of one that needs none",
      "Labels",
      { "items.0.label": "first", "items.1.label": "second" },
      [
        ["1.items.0.label", true],
        ["1.items.1.label", true]
      ]
    ]
  ])("are %s", ([, classType, inputs, parameters]) =>
    Effect.map(make(alone(classType, inputs)), (template) =>
      assert.deepStrictEqual(
        Array.map(template.parameters, ({ address, required }) => [address, required] as const),
        parameters
      )
    )
  )

  it.effect.each<readonly [what: string, classType: string, inputs: Inputs, problems: ReadonlyArray<string>]>([
    [
      "past the most an Autogrow has, or by a name it does not grow",
      "Mix",
      { "weights.weight0": 0.5, "weights.weight3": 1, "weights.w1": 1 },
      ["UnknownInput 1.weights.weight3, near nothing", "UnknownInput 1.weights.w1, near nothing"]
    ],
    [
      "short of the fewest links an Autogrow needs",
      "Batch",
      {},
      ["MissingInput 1.images.image0", "MissingInput 1.images.image1"]
    ],
    ["without the option of a DynamicCombo", "Pick", {}, ["MissingInput 1.mode"]],
    ["without the option of one in another's", "Pick", { mode: "encode" }, ["MissingInput 1.mode.codec"]],
    [
      "with an option that is none",
      "Pick",
      { mode: "medium" },
      ["UnknownChoice 1.mode (1.mode): medium, of fast, encode, plain"]
    ],
    [
      "with one that is near another's",
      "Pick",
      { mode: "encode", "mode.codec": "h265" },
      ["UnknownChoice 1.mode.codec (1.mode.codec): h265, near h264"]
    ],
    [
      "with values its option's inputs do not take",
      "Pick",
      { mode: "fast", "mode.steps": 0, "mode.seed": 7 },
      ["BadValue 1.mode.steps (1.mode.steps): Expected a value greater than or equal to 1"]
    ],
    [
      "with values a row past the fewest does not take",
      "Loras",
      {
        "loras.0.name": "a.safetensors",
        "loras.0.strength": 1,
        "loras.1.name": "missing.safetensors",
        "loras.1.strength": 99
      },
      [
        "UnknownChoice 1.loras.1.name (1.loras.1.name): missing.safetensors, of a.safetensors, b.safetensors",
        "BadValue 1.loras.1.strength (1.loras.1.strength): Expected a value less than or equal to 10"
      ]
    ]
  ])("are refused %s", ([, classType, inputs, problems]) =>
    Effect.map(problemsOf(make(alone(classType, inputs))), (found) => assert.deepStrictEqual(found, problems))
  )

  it.effect("are set as any other, and what chooses them cannot be", () =>
    Effect.gen(function* () {
      const template = yield* make(alone("Pick", { mode: "fast", "mode.steps": 4, "mode.seed": 7 }))
      assert.deepStrictEqual(inputsOf(yield* Template.apply(template, { "1.mode.steps": 8 }), "1"), {
        mode: "fast",
        "mode.steps": 8,
        "mode.seed": 7
      })
      assert.deepStrictEqual(yield* problemsOf(Template.apply(template, { "1.mode.steps": 0, "1.mode": "plain" })), [
        "BadValue 1.mode.steps (1.mode.steps): Expected a value greater than or equal to 1",
        "NotSettable 1.mode (1.mode): it chooses which other inputs the node has, which a template cannot change yet"
      ])
    })
  )

  it.effect("are of any name when the definition does not say which", () =>
    Effect.gen(function* () {
      const template = yield* make({
        "1": node("ExampleDynamic", { "values.value0": ["2", 0], either: ["2", 0], anything: ["2", 0] }),
        "2": load("dog.png"),
        "3": save(["1", 0])
      })
      assert.deepStrictEqual(addressesOf(template), ["2.image", "3.filename_prefix"])
    })
  )
})

// -----------------------------------------------------------------------------
// Settings
// -----------------------------------------------------------------------------

describe("a template's settings", () => {
  it.effect("give inputs names, descriptions and defaults", () =>
    Effect.gen(function* () {
      const template = yield* make(txt2img, {
        description: "A cat",
        params: {
          prompt: { input: "Positive.text", description: "What to draw" },
          "Negative.text": { input: "7.text", description: "What not to draw", default: undefined },
          steps: { input: "3.steps", default: 30 }
        }
      })
      const about = (address: string) => {
        const { description, names, value } = parameterAt(template, address)
        return [names, description, value]
      }
      assert.deepStrictEqual(about("6.text"), [["Positive.text", "prompt"], "What to draw", "a cat in a hat"])
      assert.deepStrictEqual(about("7.text"), [["Negative.text"], "What not to draw", "blurry"])
      assert.deepStrictEqual(about("3.steps"), [["KSampler.steps", "steps"], undefined, 30])
      assert.strictEqual(inputsOf(template.workflow, "3")["steps"], 30)
      assert.strictEqual(template.description, "A cat")
    })
  )

  it.effect("reach a host with their defaults as JSON.stringify writes them", () =>
    Effect.gen(function* () {
      const settings = params({ boxes: { input: "1.array", default: [{ color: undefined, weight: Number.NaN }] } })
      const sent: unknown = yield* Schema.encodeEffect(Schema.toCodecJson(Template.Settings))(settings)
      assert.deepStrictEqual(sent, params({ boxes: { input: "1.array", default: [{ weight: null }] } }))
    })
  )

  it.effect.each<
    readonly [what: string, params: NonNullable<Template.Settings["params"]>, problems: ReadonlyArray<string>]
  >([
    ["no input", { nothing: { input: "Positive.txt" } }, ["UnknownName Positive.txt, near Positive.text"]],
    ["a key every object has", { prompt: { input: "toString" } }, ["UnknownName toString, near nothing"]],
    [
      "a connected input",
      { model: { input: "KSampler.model" } },
      ["NotSettable KSampler.model (3.model): it is connected to node 4"]
    ],
    [
      "an input by the name of another",
      { "Negative.text": { input: "6.text" } },
      ["AmbiguousName Negative.text: 6.text, 7.text"]
    ],
    ["an input by the address of another", { "7.text": { input: "6.text" } }, ["AmbiguousName 7.text: 6.text, 7.text"]],
    [
      "an input with a default it does not take",
      { steps: { input: "3.steps", default: 0 } },
      ["BadValue steps (3.steps): Expected a value greater than or equal to 1"]
    ],
    [
      "one input twice, each with a default",
      { width: { input: "5.width", default: 640 }, wide: { input: "Empty Latent Image.width", default: 768 } },
      ["Conflict 5.width: width, wide"]
    ]
  ])("cannot name %s", ([, given, problems]) =>
    Effect.map(problemsOf(make(txt2img, params(given))), (found) => assert.deepStrictEqual(found, problems))
  )

  it.effect("put a default in place of a value the server lacks, and give a leftover node any", () =>
    Effect.gen(function* () {
      const loader = node("CheckpointLoaderSimple", { ckpt_name: "missing.safetensors" })
      const model = { input: "4.ckpt_name", default: "sd_xl_base_1.0.safetensors" }
      const template = yield* make({ ...txt2img, "4": loader }, params({ model }))
      assert.strictEqual(inputsOf(template.workflow, "4")["ckpt_name"], model.default)
      const spare = { input: "10.ckpt_name", default: "gone.safetensors" }
      assert.deepStrictEqual(yield* problemsOf(make({ ...txt2img, "10": loader }, params({ spare }))), [])
    })
  )

  it.effect("leave a file an upload replaces unchecked, by whatever name, and nothing else", () =>
    Effect.gen(function* () {
      // Saved on a server that had other files and upscale methods.
      const elsewhere = { ...upscale, "1": load("bird.png", "Photo") }
      assert.lengthOf(yield* problemsOf(make(elsewhere)), 1)
      assert.deepStrictEqual(yield* problemsOf(make(elsewhere, undefined, { uploading: ["Photo.image"] })), [])
      const photo = { input: "1.image", default: "fish.png" }
      const template = yield* make(elsewhere, params({ photo }), { uploading: ["photo"] })
      assert.strictEqual(inputsOf(template.workflow, "1")["image"], "fish.png")
      // An input that takes no upload: `apply` reports the name.
      const method = { ...upscale, "2": scale({ image: ["1", 0], upscale_method: "sinc" }) }
      assert.deepStrictEqual(
        yield* problemsOf(make(method, undefined, { uploading: ["2.upscale_method", "nothing"] })),
        ["UnknownChoice 2.upscale_method (2.upscale_method): sinc, of nearest-exact, bilinear, area"]
      )
    })
  )
})

// -----------------------------------------------------------------------------
// Names
// -----------------------------------------------------------------------------

const int = (title: string) => node("PrimitiveInt", { value: 7 }, title)
const text = (title: string) => node("PrimitiveString", { value: "a cat" }, title)
const shown = node("Any", { source: ["2", 0] })

describe("the names of an input", () => {
  // What a name typed with the text `30` sets, in every way a name is read:
  // the text by the input's type, then the input.
  it.effect.each<
    readonly [what: string, workflow: Workflow, name: string, sets: readonly [node: string, value: unknown] | string]
  >([
    ["its address", { "1": int("Steps"), "2": text("Text"), "3": shown }, "1.value", ["1", 30]],
    ["its node's title", { "1": int("Steps"), "2": text("Text"), "3": shown }, "Steps.value", ["1", 30]],
    [
      "its node's title, as text for text",
      { "1": int("Steps"), "2": text("Text"), "3": shown },
      "Text.value",
      ["2", "30"]
    ],
    [
      "a title several nodes have, when one has that input",
      { "1": int("Main"), "2": text("Text"), "3": node("Any", { source: ["2", 0] }, "Main") },
      "Main.value",
      ["1", 30]
    ],
    [
      "no title of several nodes with that input",
      { "1": int("Main"), "2": text("Main"), "3": shown },
      "Main.value",
      "AmbiguousName Main.value: 1.value, 2.value"
    ],
    [
      "no title of several nodes with that input, one of them linked",
      { "1": int("Main"), "2": node("PrimitiveInt", { value: ["1", 0] }, "Main"), "3": shown },
      "Main.value",
      "AmbiguousName Main.value: 1.value, 2.value"
    ],
    [
      "an address, before the title of another node",
      { "1": int("2"), "2": text("Text"), "3": shown },
      "2.value",
      ["2", "30"]
    ],
    ["nothing else", { "2": text("Text"), "3": shown }, "text.value", "UnknownName text.value, near Text.value"],
    ["no key every object has", { "2": text("Text"), "3": shown }, "toString", "UnknownName toString, near nothing"]
  ])("are %s", ([, workflow, name, sets]) =>
    Effect.gen(function* () {
      const template = yield* make(workflow)
      const values = Template.valuesFromText(template.parameters, { [name]: "30" })
      if (String.isString(sets)) {
        assert.deepStrictEqual(values, { [name]: "30" })
        assert.deepStrictEqual(yield* problemsOf(Template.apply(template, values)), [sets])
        return
      }
      const [nodeId, value] = sets
      const { names } = parameterAt(template, `${nodeId}.value`)
      assert.include([`${nodeId}.value`, ...names], name)
      assert.deepStrictEqual(
        yield* Template.apply(template, values),
        withInputs(template.workflow, { [nodeId]: { value } })
      )
    })
  )

  it.effect("leave out a title's name that is an address, or two titles' names that meet", () =>
    Effect.gen(function* () {
      const template = yield* make({
        "1": int("2"),
        "2": text("Text"),
        "3": shown,
        "4": node("Pick", { mode: "fast", "mode.steps": 4, "mode.seed": 7 }, "a"),
        "5": node("Pick", { mode: "plain", extra: "h264", "extra.crf": 3 }, "a.mode"),
        "6": node("Seeded", { seed: 7 }, "a.mode")
      })
      assert.deepStrictEqual(
        Array.map(template.parameters, ({ address, names }) => [address, ...names]),
        [
          ["1.value"],
          ["2.value", "Text.value"],
          ["4.mode.steps", "a.mode.steps"],
          ["4.mode.seed"],
          ["5.extra.crf", "a.mode.extra.crf"],
          ["6.seed"],
          ["6.noise_seed", "a.mode.noise_seed"]
        ]
      )
      assert.deepStrictEqual(yield* problemsOf(Template.apply(template, { "a.mode.seed": 1 })), [
        "AmbiguousName a.mode.seed: 4.mode.seed, 6.seed"
      ])
    })
  )

  it.effect("can be keys every object has", () =>
    Effect.gen(function* () {
      const workflow = { ...txt2img, "6": node("CLIPTextEncode", { text: "a cat", clip: ["4", 1] }, "constructor") }
      const template = yield* make(workflow, params({ constructor: { input: "6.text" } }))
      assert.deepStrictEqual(parameterAt(template, "6.text").names, ["constructor.text", "constructor"])
      assert.strictEqual(inputsOf(yield* Template.apply(template, { constructor: "a dog" }), "6")["text"], "a dog")
    })
  )
})

// -----------------------------------------------------------------------------
// Setting values
// -----------------------------------------------------------------------------

// A Random that fails the test when anything draws from it.
const unused: Random.Random = {
  nextIntUnsafe: () => assert.fail("drew a random number"),
  nextDoubleUnsafe: () => assert.fail("drew a random number")
}

// txt2img, with the server's samplers replaced by `samplers`.
const withSamplers = (samplers: ReadonlyArray<string>) =>
  Effect.flatMap(specs, (all) =>
    Template.make(
      sampling({ sampler_name: "ddim" }),
      Record.map(all, (spec) => ({
        ...spec,
        inputs: Array.map(spec.inputs, (slot) =>
          slot.name === "sampler_name" ? NodeSpec.inputSlot(slot.name, [samplers], true) : slot
        )
      }))
    )
  )

describe("Template.apply", () => {
  it.effect("sets values by address, title and declared name, leaving the template as it was", () =>
    Effect.gen(function* () {
      const template = yield* make(txt2img, params({ prompt: { input: "Positive.text" } }))
      const values = { prompt: "a dog", "Negative.text": "dark", "3.steps": 25, "KSampler.sampler_name": "dpmpp_2m" }
      assert.deepStrictEqual(
        yield* Template.apply(template, values),
        withInputs(template.workflow, {
          "3": { steps: 25, sampler_name: "dpmpp_2m" },
          "6": { text: "a dog" },
          "7": { text: "dark" }
        })
      )
      assert.strictEqual(inputsOf(template.workflow, "6")["text"], "a cat in a hat")
    })
  )

  it.effect.each<readonly [what: string, values: Inputs, problems: ReadonlyArray<string>]>([
    ["nothing", {}, []],
    [
      "every bad name and value at once",
      { "3.model": "nope", "3.steps": 0, denoise: 0.5, "KSampler.cfg": 7, "3.cfg": 6 },
      [
        "NotSettable 3.model (3.model): it is connected to node 4",
        "BadValue 3.steps (3.steps): Expected a value greater than or equal to 1",
        "UnknownName denoise, near KSampler.denoise",
        "Conflict 3.cfg: KSampler.cfg, 3.cfg"
      ]
    ],
    ["a name in the wrong case", { "positive.text": "a fox" }, ["UnknownName positive.text, near Positive.text"]],
    ["a name without its node", { steps: 30 }, ["UnknownName steps, near KSampler.steps"]],
    ["the nearest of an input's names, a declared one", { promt: "a fox" }, ["UnknownName promt, near prompt"]],
    ["the nearest of an input's names, its address", { "3.step": 30 }, ["UnknownName 3.step, near 3.steps"]],
    [
      "a choice in the wrong case",
      { "3.sampler_name": "Euler" },
      ["UnknownChoice 3.sampler_name (3.sampler_name): Euler, near euler"]
    ],
    [
      "a choice near none",
      { "3.sampler_name": "ddim" },
      ["UnknownChoice 3.sampler_name (3.sampler_name): ddim, of euler, euler_ancestral, dpmpp_2m"]
    ],
    ["text for a number", { "3.steps": "12" }, ["BadValue 3.steps (3.steps): Expected number"]],
    ["what is no number", { "3.cfg": Number.NaN }, ["BadValue 3.cfg (3.cfg): Expected a finite number"]],
    // As JSON it is the text "<redacted>", which would be drawn.
    ["a secret for a text", { "6.text": Redacted.make("key") }, ["BadValue 6.text (6.text): Expected string"]],
    [
      "text that reads as no number, and why",
      { "3.steps": "0x10", "3.cfg": " 8 " },
      [
        'BadValue 3.steps (3.steps): Expected a decimal number, got "0x10"',
        'BadValue 3.cfg (3.cfg): Expected a decimal number, got " 8 "'
      ]
    ]
  ])("reports %s", ([, values, problems]) =>
    Effect.gen(function* () {
      const template = yield* make(txt2img, params({ prompt: { input: "Positive.text" } }))
      assert.deepStrictEqual(yield* problemsOf(Template.apply(template, values)), problems)
    })
  )

  it.effect.each<readonly [samplers: number, problem: string]>([
    [0, "of nothing"],
    [
      10,
      `of ${Array.join(
        Array.makeBy(10, (index) => `s${index}`),
        ", "
      )}`
    ],
    [11, "of 11"]
  ])("offers the choices of a list of %s when none is near", ([count, offered]) =>
    Effect.gen(function* () {
      const samplers = count === 0 ? [] : Array.makeBy(count, (index) => `s${index}`)
      assert.deepStrictEqual(yield* problemsOf(withSamplers(samplers)), [
        `UnknownChoice 3.sampler_name (3.sampler_name): ddim, ${offered}`
      ])
    })
  )

  it.effect("sets an input the class does not declare to nothing", () =>
    Effect.gen(function* () {
      const template = yield* make({
        "1": node("LoadImage", { image: "dog.png", image_2: "cat.png" }),
        "2": save(["1", 0])
      })
      assert.deepStrictEqual(inputsOf(yield* Template.apply(template, {}), "1"), {
        image: "dog.png",
        image_2: "cat.png"
      })
      assert.deepStrictEqual(yield* problemsOf(Template.apply(template, { "1.image_2": "dog.png" })), [
        "NotSettable 1.image_2 (1.image_2): the server does not say what values it takes"
      ])
    })
  )

  it.effect("sets an optional input the workflow left out, and misses a required one", () =>
    Effect.gen(function* () {
      const template = yield* make({
        "1": load("cat.png"),
        "2": node("ImageScaleBy", { image: ["1", 0], scale_by: 2 }),
        "3": save(["2", 0])
      })
      assert.deepStrictEqual(yield* problemsOf(Template.apply(template, { "2.sharpen": true })), [
        "MissingValue 2.upscale_method"
      ])
      assert.deepStrictEqual(yield* problemsOf(Template.apply(template, { "2.upscale_method": 7 })), [
        "UnknownChoice 2.upscale_method (2.upscale_method): 7, of nearest-exact, bilinear, area"
      ])
      const set = yield* Template.apply(template, { "2.sharpen": true, "2.upscale_method": "area" })
      assert.deepStrictEqual(inputsOf(set, "2"), {
        image: ["1", 0],
        scale_by: 2,
        sharpen: true,
        upscale_method: "area"
      })
    })
  )

  it.effect.each<readonly [what: string, options: Template.ApplyOptions, problems: ReadonlyArray<string>]>([
    ["any output node reads from", {}, ["MissingValue 5.text"]],
    ["the output nodes a run asks for read from", { outputs: ["Big"] }, []],
    ["another output node a run asks for reads from", { outputs: ["Words"] }, ["MissingValue 5.text"]],
    [
      "any output node reads from when it asks for one that is not there",
      { outputs: ["Bigg"] },
      ["UnknownOutput Bigg, near Big", "MissingValue 5.text"]
    ]
  ])("misses the values of the nodes %s", ([, options, problems]) =>
    Effect.gen(function* () {
      const template = yield* make({
        ...upscale,
        "5": node("Named", {}, "Words"),
        // No output node reads this one.
        "6": node("EmptyLatentImage")
      })
      assert.deepStrictEqual(yield* problemsOf(Template.apply(template, {}, options)), problems)
    })
  )

  it.effect("sets the names of uploaded files, on inputs that take them", () =>
    Effect.gen(function* () {
      const template = yield* make(upscale)
      const uploaded = yield* Template.apply(template, {}, { uploaded: { "Photo.image": "bird (1).png" } })
      assert.deepStrictEqual(inputsOf(uploaded, "1"), { image: "bird (1).png" })
      assert.deepStrictEqual(
        yield* problemsOf(
          Template.apply(
            template,
            { "1.image": "cat.png" },
            { uploaded: { "Photo.image": "a.png", "2.scale_by": "b.png", "4.images": "c.png" } }
          )
        ),
        [
          "NotUploadable 2.scale_by (2.scale_by)",
          "NotSettable 4.images (4.images): it is connected to node 1",
          "Conflict 1.image: 1.image, Photo.image"
        ]
      )
    })
  )
})

// -----------------------------------------------------------------------------
// Links that take a list
// -----------------------------------------------------------------------------

describe("an input that takes a link or a list", () => {
  const boxes = [{ type: "obj", bbox: [150, 100, 900, 450], desc: "a white lighthouse" }]
  const drawn: Workflow = {
    "1": node("CreateBoundingBoxes", { editor_state: { __value__: [] }, last_incoming: { __value__: [] } }),
    "2": node("Layout", { element: ["1", 2] })
  }

  it.effect("can be set where no other node gives it, but not the one the editor keeps for itself", () =>
    Effect.gen(function* () {
      const template = yield* make(drawn)
      assert.deepStrictEqual(
        Array.map(template.parameters, ({ address, value }) => [address, value]),
        [
          ["1.editor_state", { __value__: [] }],
          ["1.bboxes", undefined],
          ["2.color_palette", undefined]
        ]
      )
    })
  )

  it.effect("is set to a list, which a workflow holds wrapped, wrapped or not", () =>
    Effect.gen(function* () {
      const values = { "1.bboxes": boxes, "2.color_palette": { __value__: ["#F5F5F0"] } }
      const set = yield* Template.apply(yield* make(drawn), values)
      assert.deepStrictEqual(
        set,
        withInputs(set, {
          "1": { editor_state: { __value__: [] }, last_incoming: { __value__: [] }, bboxes: { __value__: boxes } },
          "2": { element: ["1", 2], color_palette: { __value__: ["#F5F5F0"] } }
        })
      )
    })
  )

  it.effect("is set to what JSON makes of a list, as it is behind a host", () =>
    Effect.gen(function* () {
      const list = [{ ...boxes[0], color_palette: undefined, weight: Number.NaN }]
      // As a caller writes one, and as a workflow holds it.
      for (const given of [list, { __value__: list }]) {
        const set = yield* Template.apply(yield* make(drawn), { "1.bboxes": given })
        assert.deepStrictEqual(inputsOf(set, "1")["bboxes"], { __value__: [{ ...boxes[0], weight: null }] })
      }
    })
  )

  it.effect("is not set to anything else", () =>
    Effect.gen(function* () {
      const values = {
        "1.bboxes": "a white lighthouse",
        "1.editor_state": ["cat", 2],
        "1.last_incoming": boxes,
        "2.element": boxes,
        "2.color_palette": [0xf5f5f0]
      }
      assert.deepStrictEqual(yield* problemsOf(Template.apply(yield* make(drawn), values)), [
        "BadValue 1.bboxes (1.bboxes): Expected a list",
        "BadValue 1.editor_state (1.editor_state): Expected a list other than one text and one number, which ComfyUI reads as a link",
        "NotSettable 1.last_incoming (1.last_incoming): the editor fills this input of the node itself",
        "NotSettable 2.element (2.element): it is connected to node 1",
        "BadValue 2.color_palette (2.color_palette): Expected string\n  at [0]"
      ])
      const box = Template.apply(yield* make(drawn), { "1.bboxes": boxes[0] })
      assert.deepStrictEqual(yield* problemsOf(box), [
        'BadValue 1.bboxes (1.bboxes): Expected a list, or an object with one here\n  at ["__value__"]'
      ])
    })
  )

  // Output nodes that each need a list, one that needs none, and one that needs a list and a link, which no template sets.
  const words = { "1": node("ConvertArrayToString"), "2": node("Any", { source: ["1", 0] }, "Words") }
  const others = { "3": node("ConvertArrayToString"), "4": node("Any", { source: ["3", 0] }, "Others") }
  const picture = { "5": load("cat.png"), "6": save(["5", 0], "Picture") }
  const both = { "1": node("ConvertArrayToString"), "2": node("Layout", { color_palette: ["1", 0] }) }
  const unlinked = {
    "7": node("SaveImage", { filename_prefix: ["8", 0] }, "Unlinked"),
    "8": node("ConvertArrayToString")
  }

  // ComfyUI runs the output nodes that miss nothing, and reports the others in its answer.
  it.effect.each<
    readonly [
      what: string,
      workflow: Workflow,
      outputs: ReadonlyArray<string> | undefined,
      values: Inputs,
      problems: ReadonlyArray<string>
    ]
  >([
    ["one that the only output node needs", words, undefined, {}, ["MissingValue 1.array"]],
    ["none that is set", words, undefined, { "1.array": boxes }, []],
    ["one that the output node asked for needs", { ...words, ...picture }, ["Words"], {}, ["MissingValue 1.array"]],
    ["none while another output node runs", { ...words, ...picture }, undefined, {}, []],
    ["none that no output node reads", { ...picture, "1": words["1"] }, undefined, {}, []],
    [
      "each that would do, when none is set",
      { ...words, ...others },
      undefined,
      {},
      ["MissingValue 1.array", "MissingValue 3.array"]
    ],
    ["none when the one that is set will do", { ...words, ...others }, undefined, { "3.array": boxes }, []],
    ["the other one that an output node needs", both, undefined, { "1.array": boxes }, ["MissingValue 2.element"]],
    [
      "none that is given a value it does not take",
      words,
      undefined,
      { "1.array": 7 },
      ["BadValue 1.array (1.array): Expected a list"]
    ],
    [
      "the other one, beside a value that is refused",
      both,
      undefined,
      { "1.array": 7 },
      ["BadValue 1.array (1.array): Expected a list", "MissingValue 2.element"]
    ],
    ["only what a value can mend", { ...words, ...unlinked }, undefined, {}, ["MissingValue 1.array"]],
    [
      "the links of what runs when no value mends it",
      { ...words, ...unlinked, "9": scale({}) },
      ["Unlinked"],
      {},
      ["MissingInput 7.images"]
    ],
    [
      "none by a name that is no output node's",
      { ...words, ...unlinked, ...picture },
      ["Pictur"],
      {},
      ["UnknownOutput Pictur, near Picture"]
    ]
  ])("is asked for by the output nodes of a run: %s", ([, workflow, outputs, values, problems]) =>
    Effect.gen(function* () {
      // Whether the template was made for these output nodes or for all.
      for (const options of [{ outputs }, {}]) {
        const run = Effect.flatMap(make(workflow, undefined, options), (template) =>
          Template.apply(template, values, { outputs })
        )
        assert.deepStrictEqual(yield* problemsOf(run), problems)
      }
    })
  )

  it.effect.each<
    readonly [what: string, workflow: Workflow, options: Template.MakeOptions, required: ReadonlyArray<string>]
  >([
    ["the only output node needs it", words, {}, ["1.array"]],
    ["the only output node needs it as well as another", both, {}, ["1.array", "2.element"]],
    ["the output node asked for needs it", { ...words, ...picture }, { outputs: ["Words"] }, ["1.array"]],
    ["the only output node that can run needs it", { ...words, ...unlinked }, {}, ["1.array"]],
    ["another output node runs without it, though", { ...words, ...picture }, {}, []],
    ["another list will do, though", { ...words, ...others }, {}, []],
    ["its node can do without it, though", drawn, {}, []]
  ])("is required when %s", ([, workflow, options, required]) =>
    Effect.map(make(workflow, undefined, options), ({ parameters }) =>
      assert.deepStrictEqual(
        Array.filterMap(parameters, (parameter) =>
          parameter.required && parameter.value === undefined ? Result.succeed(parameter.address) : Result.failVoid
        ),
        required
      )
    )
  )

  it.effect("is missing too as `undefined`, which JSON leaves out", () =>
    Effect.gen(function* () {
      const unset = { ...words, "1": node("ConvertArrayToString", { array: undefined }) }
      const template = yield* make(unset)
      assert.deepStrictEqual(template.missing, [{ nodeId: "1", classType: "ConvertArrayToString", input: "array" }])
      assert.deepStrictEqual(yield* problemsOf(Template.apply(template, { "1.array": undefined })), [
        "MissingValue 1.array"
      ])
      assert.deepStrictEqual(yield* problemsOf(make({ "1": node("SaveImage", { images: undefined }) })), [
        "MissingInput 1.images"
      ])
    })
  )

  it.effect("is not missing with a default, which also replaces a list that ComfyUI takes for a link", () =>
    Effect.gen(function* () {
      const settings = params({ boxes: { input: "1.array", default: boxes } })
      const missing = [
        { nodeId: "7", classType: "SaveImage", input: "images" },
        { nodeId: "8", classType: "ConvertArrayToString", input: "array" }
      ]
      assert.deepStrictEqual((yield* make({ ...words, ...unlinked })).missing, [
        { nodeId: "1", classType: "ConvertArrayToString", input: "array" },
        ...missing
      ])
      assert.deepStrictEqual((yield* make({ ...words, ...unlinked }, settings)).missing, missing)

      const misread = { ...words, "1": node("ConvertArrayToString", { array: likeLink }) }
      assert.deepStrictEqual(yield* problemsOf(make(misread)), ["MalformedLink 1.array"])
      const set = yield* Template.apply(yield* make(misread, settings), {})
      assert.deepStrictEqual(inputsOf(set, "1"), { array: { __value__: boxes } })
    })
  )
})

describe("the seeds of a run", () => {
  const drawing = { randomizeSeeds: true }

  it.effect.each<readonly [what: string, inputs: Inputs, values: Inputs, drawn: ReadonlyArray<string>]>([
    ["one the workflow holds", { seed: 7 }, {}, ["seed"]],
    ["a required one it leaves out", {}, {}, ["seed"]],
    ["an optional one it holds", { seed: 7, noise_seed: 11 }, {}, ["seed", "noise_seed"]],
    ["none a value sets", { seed: 7, noise_seed: 11 }, { "1.seed": 7 }, ["noise_seed"]]
  ])("are drawn for %s, when asked", ([, inputs, values, drawn]) =>
    Effect.gen(function* () {
      const template = yield* make(alone("Seeded", inputs))
      const seeds = inputsOf(yield* Random.withSeed(Template.apply(template, values, drawing), "test"), "1")
      assert.sameMembers(Record.keys(seeds), Array.dedupe([...Record.keys(inputs), ...drawn]))
      for (const [name, value] of Record.toEntries(seeds)) {
        assert.isTrue(Number.isSafeInteger(value))
        assert.strictEqual(value !== Option.getOrUndefined(Record.get(inputs, name)), Array.contains(drawn, name), name)
      }
    })
  )

  it.effect.each<readonly [what: string, workflow: Workflow, values: Inputs, options: Template.ApplyOptions]>([
    ["unless asked", txt2img, {}, {}],
    ["when a value sets the only one", alone("Seeded", { seed: 7 }), { "1.seed": 8 }, drawing],
    // 76 gallery templates of ComfyUI 0.46.4 hold a width, a step count or a frame rate in one.
    [
      "for a number whose control widget starts at fixed",
      { "1": node("PrimitiveInt", { value: 1024 }), "2": node("Any", { source: ["1", 0] }) },
      {},
      drawing
    ]
  ])("are not drawn %s", ([, workflow, values, options]) =>
    Effect.gen(function* () {
      const template = yield* make(workflow)
      const applied = yield* Effect.provideService(Template.apply(template, values, options), Random.Random, unused)
      if (Record.isEmptyReadonlyRecord(values)) {
        assert.deepStrictEqual(applied, template.workflow)
      }
      assert.deepStrictEqual(Record.keys(applied), Record.keys(template.workflow))
    })
  )

  it.effect("are missed when none is drawn, and none is drawn when a value is wrong", () =>
    Effect.gen(function* () {
      const template = yield* make(alone("Seeded", {}))
      assert.deepStrictEqual(yield* problemsOf(Template.apply(template, {})), ["MissingValue 1.seed"])
      const refused = Template.apply(template, { "1.noise_seed": -1 }, drawing)
      assert.deepStrictEqual(yield* problemsOf(Effect.provideService(refused, Random.Random, unused)), [
        "BadValue 1.noise_seed (1.noise_seed): Expected a value greater than or equal to 0"
      ])
    })
  )
})

describe("Template.outputNodes", () => {
  it.effect.each<
    readonly [what: string, also: Workflow, names: ReadonlyArray<string>, found: ReadonlyArray<string> | string]
  >([
    ["ids and titles, in the order named, each once", {}, ["Small", "3", "Big", "4"], ["4", "3"]],
    ["no name", {}, [], []],
    ["an id before another's title", { "5": save(["2", 0], "3") }, ["3", "5"], ["3", "5"]],
    ["a name near a title", {}, ["Bigg"], "UnknownOutput Bigg, near Big"],
    ["a name near an id", {}, ["40"], "UnknownOutput 40, near 4"],
    // Node 5's title, 3, means node 3.
    ["a name near a title that means another", { "5": save(["2", 0], "3") }, ["30"], "UnknownOutput 30, near 3, 5"],
    ["a node that saves nothing", {}, ["Photo"], "UnknownOutput Photo, near nothing"],
    ["the id of one", {}, ["2"], "UnknownOutput 2, near nothing"],
    ["a title two have", { "5": save(["2", 0], "Big") }, ["Big"], "AmbiguousName Big: 3, 5"]
  ])("reads %s", ([, also, names, found]) =>
    Effect.gen(function* () {
      const template = yield* make({ ...upscale, ...also })
      const nodes = Template.outputNodes(template, names)
      assert.deepStrictEqual(
        String.isString(found) ? yield* problemsOf(nodes) : yield* nodes,
        String.isString(found) ? [found] : found
      )
    })
  )

  it.effect("reports every name at once", () =>
    Effect.gen(function* () {
      const nodes = Template.outputNodes(yield* make(upscale), ["Photo", "4", "Bigg"])
      assert.deepStrictEqual(yield* problemsOf(nodes), [
        "UnknownOutput Photo, near nothing",
        "UnknownOutput Bigg, near Big"
      ])
    })
  )
})

// -----------------------------------------------------------------------------
// The text of a problem
// -----------------------------------------------------------------------------

// Keyed by tag, so a new kind of problem does not type-check until its text is pinned here.
const examples: { readonly [Tag in Template.Problem["_tag"]]: readonly [Template.Problem, string] } = {
  EditorFormat: [
    Problem.cases.EditorFormat.make({}),
    "This workflow is in the editor's format (File > Save). Export it in the API format (File > Export (API)), or convert it with EditorWorkflow.toApi."
  ],
  BadSettings: [
    Problem.cases.BadSettings.make({ message: "Expected string" }),
    "The workflow's effect-comfy settings cannot be read: Expected string. Fix them, or remove them to use the defaults."
  ],
  MalformedNode: [
    Problem.cases.MalformedNode.make({ nodeId: "11", message: "Expected object" }),
    "Node 11 is not a ComfyUI node: Expected object. Export the workflow from ComfyUI again."
  ],
  UnknownNodeClass: [
    Problem.cases.UnknownNodeClass.make({ nodeId: "10", classType: "UpscaleModelLoader" }),
    "Node 10 is a UpscaleModelLoader, which this server does not have. Install the custom node that provides it, or remove node 10. If it is installed, ComfyUI's log says why it does not work."
  ],
  UnknownInput: [
    Problem.cases.UnknownInput.make({ nodeId: "5", classType: "EmptyLatentImage", input: "widht" }),
    'Node 5 sets "widht", which EmptyLatentImage does not have. Remove it, or update the node to the version that has it.'
  ],
  NoOutputNode: [
    Problem.cases.NoOutputNode.make({}),
    "The workflow has no output node, one that saves or shows a result (such as SaveImage or PreviewImage), so ComfyUI would run nothing and refuses it. Add one, linked to the result to keep."
  ],
  MalformedLink: [
    Problem.cases.MalformedLink.make({ nodeId: "3", input: "model" }),
    'Node 3\'s model holds a list that is not a link, and ComfyUI reads it as one. A link is the id of a node and the number of one of its outputs, such as ["4", 0]. A list value is sent as { "__value__": [...] }, but for one text and one number, which ComfyUI reads as a link even there: write that number as text.'
  ],
  MissingSource: [
    Problem.cases.MissingSource.make({ nodeId: "3", input: "model", source: "40" }),
    "Node 3's model is linked to node 40, which this workflow does not have. Link it to a node that is there."
  ],
  MissingOutput: [
    Problem.cases.MissingOutput.make({
      nodeId: "6",
      input: "clip",
      source: "4",
      sourceClass: "CheckpointLoaderSimple",
      slot: 3,
      outputs: 3
    }),
    "Node 6's clip is linked to output 3 of node 4 (CheckpointLoaderSimple), which has outputs 0 to 2. Link it to an output that is there."
  ],
  MissingInput: [
    Problem.cases.MissingInput.make({ nodeId: "9", classType: "SaveImage", input: "images" }),
    "Node 9 (SaveImage) requires images, which the workflow neither links nor gives a value. Link it to another node's output, or, when it has options, give it the key of one. When the editor fills it (a 3D viewer's state, say), export the workflow from the editor with File > Export (API)."
  ],
  Loop: [
    Problem.cases.Loop.make({ nodes: ["2", "3"] }),
    "Nodes 2, 3 feed each other in a loop, which ComfyUI cannot run. Remove one of the links."
  ],
  UnknownName: [
    Problem.cases.UnknownName.make({ name: "Positive.txt", closest: ["Positive.text"] }),
    '"Positive.txt" names no input of this workflow. Did you mean "Positive.text"?'
  ],
  AmbiguousName: [
    Problem.cases.AmbiguousName.make({ name: "Negative.text", candidates: ["6.text", "7.text"] }),
    '"Negative.text" could mean 6.text or 7.text. Use one of those addresses instead.'
  ],
  NotSettable: [
    Problem.cases.NotSettable.make({
      name: "KSampler.model",
      address: "3.model",
      reason: "it is connected to node 4"
    }),
    '"KSampler.model" (3.model) cannot be set: it is connected to node 4. Set an input that takes a value instead.'
  ],
  BadValue: [
    Problem.cases.BadValue.make({
      name: "steps",
      address: "3.steps",
      message: "Expected a value greater than or equal to 1"
    }),
    '"steps" (3.steps): Expected a value greater than or equal to 1. Give it a value the input takes.'
  ],
  UnknownChoice: [
    Problem.cases.UnknownChoice.make({
      name: "Model.ckpt_name",
      address: "4.ckpt_name",
      value: "sd_xl_base.safetensors",
      choices: Choices.cases.Closest.make({
        choices: ["sd_xl_base_1.0.safetensors", "SDXL/sd_xl_base.safetensors"]
      })
    }),
    '"Model.ckpt_name" (4.ckpt_name) is "sd_xl_base.safetensors", which is not one of the server\'s choices for it. Did you mean "sd_xl_base_1.0.safetensors" or "SDXL/sd_xl_base.safetensors"?'
  ],
  Conflict: [
    Problem.cases.Conflict.make({ address: "5.width", names: ["width", "wide"] }),
    "5.width is set more than once, by width and wide. Keep one of them."
  ],
  MissingValue: [
    Problem.cases.MissingValue.make({ address: "2.upscale_method" }),
    "2.upscale_method is required and has no value. Give it one by its address or a name."
  ],
  NotUploadable: [
    Problem.cases.NotUploadable.make({ name: "Upscale.scale_by", address: "2.scale_by" }),
    '"Upscale.scale_by" (2.scale_by) does not take an uploaded file. Upload to an image input, or give this one a value.'
  ],
  UnknownOutput: [
    Problem.cases.UnknownOutput.make({ name: "Preview", closest: [] }),
    '"Preview" names no output node of this workflow. Use the title or id of one of its output nodes.'
  ]
}

const unknownChoice = (value: NodeSpec.Choice, choices: Template.Choices) =>
  Template.describeProblem(
    Problem.cases.UnknownChoice.make({ name: "sampler", address: "3.sampler_name", value, choices })
  )

describe("Template.describeProblem", () => {
  it.each(Record.toEntries(examples))("says what is wrong and how to fix it: %s", (_, [problem, description]) => {
    assert.strictEqual(Template.describeProblem(problem), description)
    // Each has its words in the tests of templates too.
    assert.isNotEmpty(brief(problem))
  })

  it.each<readonly [what: string, choices: Template.Choices, offered: string]>([
    [
      "a few choices",
      Choices.cases.All.make({ choices: ["euler", "euler_ancestral", "dpmpp_2m"] }),
      'Use one of its choices: "euler", "euler_ancestral" or "dpmpp_2m".'
    ],
    ["the only choice", Choices.cases.All.make({ choices: ["euler"] }), 'Its only choice is "euler".'],
    [
      "none, where there are none",
      Choices.cases.All.make({ choices: [] }),
      "The server has no choices for it. Add one to the server (such as a model file), then try again."
    ],
    [
      "none of many, but how many there are",
      Choices.cases.Many.make({ count: 240 }),
      "The server has 240 choices for it. List the parameters to see them."
    ],
    ["the nearest", Choices.cases.Closest.make({ choices: ["ddim_a", "ddim_b"] }), 'Did you mean "ddim_a" or "ddim_b"?']
  ])("offers %s", (_, choices, offered) => {
    assert.strictEqual(
      unknownChoice("ddim", choices),
      `"sampler" (3.sampler_name) is "ddim", which is not one of the server's choices for it. ${offered}`
    )
  })

  it.each<readonly [what: string, value: NodeSpec.Choice, repeated: string]>([
    ["escaped", 'say "hi"\n\\\u0001', '"say \\"hi\\"\\n\\\\\\u0001"'],
    ["cut when it is long", String.repeat("a", 500), `"${String.repeat("a", 200)}..." (500 characters)`],
    ["bare when it is a number", 7, "7"]
  ])("repeats a value %s", (_, value, repeated) => {
    assert.include(unknownChoice(value, Choices.cases.All.make({ choices: [] })), ` is ${repeated}, which`)
  })

  it.effect("reads and makes a name problem without nearest names, as older servers and code have it", () =>
    Effect.gen(function* () {
      const without = Problem.cases.UnknownOutput.make({ name: "x", closest: [] })
      assert.deepStrictEqual(Problem.cases.UnknownOutput.make({ name: "x" }), without)
      assert.deepStrictEqual(yield* Schema.decodeEffect(Problem)({ _tag: "UnknownOutput", name: "x" }), without)
    })
  )
})
