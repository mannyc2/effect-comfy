/**
 * Templates through a client: where their workflows come from, the server's
 * node classes they are checked against, and what a run of one sends.
 * `test/workflow/Template.test.ts` tests what is checked.
 */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, MutableRef, Option, Queue, Random, Record, Schema, Stream, String } from "effect"
import type { Rpc } from "effect/rpc"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyConnection, ComfyError, type ComfyRpcs, ComfySchema } from "../src/index.ts"
import { Graph } from "../src/graph/index.ts"
import { FakeComfy, Samples } from "../src/testing/index.ts"
import { ApiWorkflow, EditorWorkflow, Template, type Workflow } from "../src/workflow/index.ts"
import { FakeComfyNode, fakeComfyNodeWith } from "./FakeComfyNode.ts"
import * as Nodes from "./fixtures/nodes.ts"
import * as Network from "./network.ts"
import { load, node, problemsOf, save, scale } from "./templates.ts"

const { txt2img, txt2imgEditor, upscale } = Samples

type Inputs = Readonly<Record<string, unknown>>
type Run = Rpc.PayloadConstructor<typeof ComfyRpcs.RunTemplate>

const Env = ComfyClient.layerFromConnection.pipe(Layer.provideMerge(FakeComfyNode))

const client = ComfyClient.ComfyClient

const { Gallery, Inline, Saved } = ComfySchema.TemplateSource.cases
const inline = (workflow: Workflow.Workflow) => Inline.make({ workflow })
const saved = (path: string) => Saved.make({ path: ComfySchema.WorkflowPath.make(path) })
const galleryName = (name: string) => ComfySchema.GalleryName.make(name)

const file = (filename: string) => ({ filename, bytes: new Uint8Array([1, 2, 3]) })

// Saved on a server that had another model, in both formats.
const elsewhere = { ...txt2img, "4": node("CheckpointLoaderSimple", { ckpt_name: "theirs.safetensors" }, "Model") }
const elsewhereEditor = {
  ...txt2imgEditor,
  nodes: Array.map(txt2imgEditor.nodes, (each) =>
    each.type === "CheckpointLoaderSimple" ? { ...each, widgets_values: ["theirs.safetensors"] } : each
  )
}
const model = "sd_xl_base_1.0.safetensors"

const addressesOf = ({ parameters }: Template.Description) => Array.map(parameters, ({ address }) => address)

// What the prompt of txt2img answers to.
const namesOfText = ({ parameters }: Template.Description) =>
  Option.map(
    Array.findFirst(parameters, ({ address }) => address === "6.text"),
    ({ names }) => names
  )

const Posted = Schema.Struct({
  prompt: Schema.Record(Schema.String, ApiWorkflow.ApiNode),
  partial_execution_targets: Schema.optional(Schema.Array(Schema.String)),
  extra_data: Schema.optional(Schema.Record(Schema.String, Schema.Unknown))
})

const posts = Effect.flatMap(FakeComfy.Fake, (fake) => fake.posted("/prompt"))
const uploads = Effect.flatMap(FakeComfy.Fake, (fake) => fake.uploadBodies)

// What the last prompt was posted with.
const lastPost = Effect.flatMap(posts, (bodies) =>
  Effect.orDie(Schema.decodeUnknownEffect(Posted)(Option.getOrUndefined(Array.last(bodies))))
)

const inputsOf = (prompt: typeof Posted.Type.prompt, nodeId: string) =>
  prompt[nodeId]?.inputs ?? assert.fail(`no node ${nodeId}`)

const lastSeed = Effect.map(lastPost, ({ prompt }) => inputsOf(prompt, "3")["seed"])

// -----------------------------------------------------------------------------
// Describing a template
// -----------------------------------------------------------------------------

layer(Env, { buildPerTest: true })("DescribeTemplate", (test) => {
  test.effect.each<
    readonly [what: string, source: ComfySchema.TemplateSource, addresses: ReadonlyArray<string>, outputs: string]
  >([
    [
      "a workflow in the API format",
      inline(upscale),
      ["1.image", "2.upscale_method", "2.scale_by", "2.sharpen", "3.filename_prefix", "4.filename_prefix"],
      "3, 4"
    ],
    [
      "a saved one",
      saved("api/upscale.json"),
      ["1.image", "2.upscale_method", "2.scale_by", "2.sharpen", "3.filename_prefix", "4.filename_prefix"],
      "3, 4"
    ],
    [
      "one in the editor's format, with a subgraph",
      inline(Samples.subgraphEditor),
      ["1.image", "3.filename_prefix", "2:4.upscale_method", "2:4.scale_by", "2:4.sharpen"],
      "3"
    ],
    [
      "one of a custom node's gallery",
      Gallery.make({ name: galleryName("scale-photo"), module: galleryName("comfyui-scaler") }),
      ["1.image", "3.filename_prefix", "2:4.upscale_method", "2:4.scale_by", "2:4.sharpen"],
      "3"
    ]
  ])("describes %s", ([, source, addresses, outputs]) =>
    Effect.gen(function* () {
      const description = yield* (yield* client)("DescribeTemplate", { source })
      assert.deepStrictEqual(addressesOf(description), addresses)
      assert.strictEqual(
        Array.join(
          Array.map(description.outputs, ({ nodeId }) => nodeId),
          ", "
        ),
        outputs
      )
    })
  )

  test.effect("describes a saved workflow with the settings it carries, unless given others", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const own = yield* comfy("DescribeTemplate", { source: saved("txt2img.json") })
      assert.deepStrictEqual(own.settings, FakeComfy.savedSettings)
      assert.deepStrictEqual(namesOfText(own), Option.some(["Positive.text", "prompt"]))
      const settings = { params: { words: { input: "6.text" } } }
      const given = yield* comfy("DescribeTemplate", { source: saved("txt2img.json"), settings })
      assert.deepStrictEqual(namesOfText(given), Option.some(["Positive.text", "words"]))
    })
  )

  test.effect("reports a class the server lacks with the other problems, and a workflow built with Graph", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const source = inline({ ...txt2img, "10": node("UpscaleModelLoader") })
      const settings = { params: { prompt: { input: "Prompt.text" } } }
      assert.deepStrictEqual(yield* problemsOf(comfy("DescribeTemplate", { source, settings })), [
        "UnknownNodeClass 10: UpscaleModelLoader",
        "UnknownName Prompt.text, near nothing"
      ])
      const built = Graph.build((graph) => {
        const photo = graph.add(Nodes.LoadImage, { image: "bird.png" }, { title: "Photo" })
        graph.add(Nodes.SaveImage, {
          images: graph.add(Nodes.ImageScaleBy, { image: photo.IMAGE, scale_by: 100 }),
          filename_prefix: "big"
        })
      })
      const outOfRange = "AboveMax 2.scale_by: 100 > 8"
      assert.deepStrictEqual(yield* problemsOf(comfy("DescribeTemplate", { source: inline(built) })), [
        "UnknownChoice 1.image: bird.png, of cat.png, dog.png",
        outOfRange
      ])
      // The file will be uploaded.
      assert.deepStrictEqual(
        yield* problemsOf(comfy("DescribeTemplate", { source: inline(built), uploading: ["Photo.image"] })),
        [outOfRange]
      )
    })
  )

  test.effect("checks only what the outputs asked for need, as a run of them does", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const source = inline({ ...upscale, "8": load("bird.png"), "9": save(["8", 0], "Elsewhere") })
      assert.deepStrictEqual(yield* problemsOf(comfy("DescribeTemplate", { source })), [
        "UnknownChoice 8.image: bird.png, of cat.png, dog.png"
      ])
      const { outputs } = yield* comfy("DescribeTemplate", { source, outputs: ["Big"] })
      assert.deepStrictEqual(
        Array.map(outputs, ({ nodeId }) => nodeId),
        ["3", "4", "9"]
      )
    })
  )

  test.effect("fails for a template the gallery does not have", () =>
    Effect.gen(function* () {
      const source = Gallery.make({ name: galleryName("nope") })
      const error = yield* Effect.flip((yield* client)("DescribeTemplate", { source }))
      assert.instanceOf(error, ComfyError.ComfyRequestError)
      assert.include(error.message, 'no workflow named "nope"')
    })
  )

  test.effect("refuses a saved or gallery workflow that is broken, as one it is given", () =>
    Effect.gen(function* () {
      const { comfy } = yield* Network.through(({ path }) =>
        String.endsWith(path, ".json") ? Network.answers({ ...txt2img, "9": { inputs: {} } }) : Network.passes
      )
      for (const source of [saved("broken.json"), Gallery.make({ name: galleryName("broken") })]) {
        for (const call of [comfy("DescribeTemplate", { source }), Stream.runDrain(comfy("RunTemplate", { source }))]) {
          const error = yield* Effect.flip(Effect.asVoid(call))
          assert.instanceOf(error, ComfyError.PromptValidationError)
          assert.strictEqual(error.errorType, "invalid_workflow")
          assert.include(error.message, 'at ["9"]["class_type"]')
        }
      }
      assert.deepStrictEqual(yield* posts, [])
    })
  )

  test.effect("gives what Template.outputNodes reads, to find a run's images by their node's title", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const description = yield* comfy("DescribeTemplate", { source: inline(txt2img) })
      const [nodeId] = yield* Template.outputNodes(description, ["Save Image"])
      const outputs = yield* ComfySchema.outputsOf(comfy("RunTemplate", { source: inline(txt2img) }))
      assert.lengthOf(ComfySchema.imagesOf(outputs, { nodeId }), 1)
    })
  )
})

// -----------------------------------------------------------------------------
// The classes a template is checked against
// -----------------------------------------------------------------------------

const loadImage = (images: ReadonlyArray<string>) => ({
  name: "LoadImage",
  input: { required: { image: [images, { image_upload: true }] } },
  output: ["IMAGE", "MASK"]
})

// A custom node that makes an image from its widgets.
const added = (widgets: Inputs) => ({
  name: "Added",
  python_module: "custom_nodes.added",
  input: { required: widgets },
  output: ["IMAGE"]
})
const label = ["STRING", {}]

const addedInEditor = (...values: ReadonlyArray<unknown>) =>
  inline({
    version: 0.4,
    nodes: [
      { id: 1, type: "Added", outputs: [{ name: "IMAGE", type: "IMAGE", links: [1] }], widgets_values: values },
      { id: 2, type: "SaveImage", inputs: [{ name: "images", type: "IMAGE", link: 1 }], widgets_values: ["out"] }
    ],
    links: [[1, 1, 0, 2, 0, "IMAGE"]]
  })

const definitionPath = "/api/object_info/"

// A client of a ComfyUI whose definitions change while it runs. `define` sets
// what it answers for some classes, and `asked` gives those asked for since the
// last time.
const changing = Effect.gen(function* () {
  const defined = MutableRef.make<Readonly<Record<string, object>>>({})
  const asked = yield* Queue.unbounded<string>()
  const { comfy, connection } = yield* Network.through(({ path }) => {
    if (!String.startsWith(path, definitionPath)) {
      return Network.passes
    }
    const classType = String.slice(path, definitionPath.length)
    Queue.offerUnsafe(asked, classType)
    return Option.match(Record.get(MutableRef.get(defined), classType), {
      onNone: () => Network.passes,
      onSome: (definition) => Network.answers({ [classType]: definition })
    })
  })
  // Connected first: the socket a run opens would be a reconnect, after which
  // every class is asked for again.
  yield* connection.events
  return {
    comfy,
    define: (definitions: Readonly<Record<string, object>>) => Effect.sync(() => MutableRef.set(defined, definitions)),
    asked: Effect.map(Queue.clear(asked), (classes) => Array.sort(classes, String.Order))
  }
})

layer(Env, { buildPerTest: true })("The classes a template is checked against", (test) => {
  test.effect("are asked for once a minute, and again after a reconnect", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const { classRequests } = yield* FakeComfy.Fake
      const requests = Effect.andThen(
        comfy("DescribeTemplate", { source: inline(txt2img) }),
        Effect.map(classRequests, (classes) => classes.length)
      )
      assert.deepStrictEqual([yield* requests, yield* requests], [6, 6])
      yield* TestClock.adjust("1 minute")
      assert.strictEqual(yield* requests, 12)
      yield* (yield* ComfyConnection.ComfyConnection).events
      // Whatever asks about a class first.
      yield* comfy("GetObjectInfo", { nodeClass: "KSampler" })
      assert.strictEqual(yield* requests, 19)
    })
  )

  test.effect.each<
    readonly [
      what: string,
      before: Readonly<Record<string, object>>,
      described: ComfySchema.TemplateSource,
      after: Readonly<Record<string, object>>,
      source: ComfySchema.TemplateSource,
      asked: string
    ]
  >([
    [
      "lists a file it did not",
      { LoadImage: loadImage(["cat.png"]) },
      inline(upscale),
      { LoadImage: loadImage(["cat.png", "bird.png"]) },
      inline({ ...upscale, "1": load("bird.png") }),
      "LoadImage"
    ],
    [
      "is there now",
      {},
      inline({ "1": node("Added", { label: "hi" }), "2": save(["1", 0]) }),
      { Added: added({ label }) },
      inline({ "1": node("Added", { label: "hi" }), "2": save(["1", 0]) }),
      "Added"
    ],
    [
      "is there now, in the editor's format",
      {},
      addedInEditor("hi"),
      { Added: added({ label }) },
      addedInEditor("hi"),
      "Added"
    ],
    [
      "has another widget",
      { Added: added({ label }) },
      addedInEditor("hi"),
      { Added: added({ label, count: ["INT", {}] }) },
      addedInEditor("hi", 3),
      "Added"
    ]
  ])("are asked for again, that one alone, when one %s", ([, before, described, after, source, again]) =>
    Effect.gen(function* () {
      const { asked, comfy, define } = yield* changing
      yield* define(before)
      yield* Effect.exit(comfy("DescribeTemplate", { source: described }))
      yield* asked
      yield* define(after)
      yield* comfy("DescribeTemplate", { source })
      assert.deepStrictEqual(yield* asked, [again])
    })
  )

  test.effect("are asked for again once when a run's value is no choice, and then the value is refused", () =>
    Effect.gen(function* () {
      const { asked, comfy, define } = yield* changing
      const source = inline(upscale)
      yield* comfy("DescribeTemplate", { source })
      yield* asked
      // Uploaded by another client, so that ComfyUI finds the file.
      yield* (yield* client)("UploadImage", { image: file("bird.png").bytes, filename: "bird.png" })
      yield* define({ LoadImage: loadImage(["cat.png", "bird.png"]) })
      yield* Stream.runDrain(comfy("RunTemplate", { source, params: { "Photo.image": "bird.png" } }))
      assert.strictEqual(inputsOf((yield* lastPost).prompt, "1")["image"], "bird.png")
      assert.deepStrictEqual(yield* asked, ["LoadImage"])
      assert.deepStrictEqual(
        yield* problemsOf(Stream.runDrain(comfy("RunTemplate", { source, params: { "Photo.image": "fish.png" } }))),
        ["UnknownChoice Photo.image = 1.image: fish.png, of cat.png, bird.png"]
      )
      assert.deepStrictEqual(yield* asked, ["LoadImage"])
    })
  )

  // ComfyUI answers 500 for such a class, and leaves it out of the list of all.
  test.effect("leave out one whose definition fails, told from other failures by the list of all", () =>
    Effect.gen(function* () {
      const lists = yield* Queue.unbounded<string>()
      const { comfy, connection } = yield* Network.through(({ path }) => {
        if (path === "/api/object_info") {
          Queue.offerUnsafe(lists, path)
          // It has no Broken, and something in it cannot be read.
          return Network.answers({ ...Samples.objectInfo, Unreadable: {} })
        }
        return Array.contains([`${definitionPath}Broken`, `${definitionPath}ImageScaleBy`], path)
          ? Network.proxyError(500)
          : Network.passes
      })
      const broken = Effect.all([
        comfy("GetObjectInfo", { nodeClass: "Broken" }),
        problemsOf(comfy("DescribeTemplate", { source: inline({ "1": node("Broken") }) }))
      ])
      const missing = [{}, ["UnknownNodeClass 1: Broken"]]
      assert.deepStrictEqual([yield* broken, yield* broken], [missing, missing])
      assert.lengthOf(yield* Queue.clear(lists), 1)

      const passing = yield* Effect.all([
        Effect.flip(comfy("GetObjectInfo", { nodeClass: "ImageScaleBy" })),
        Effect.flip(comfy("DescribeTemplate", { source: inline(upscale) }))
      ])
      for (const error of passing) {
        assert.instanceOf(error, ComfyError.ComfyRequestError)
        assert.strictEqual(error.status, 500)
      }

      // The server can have other classes after a reconnect.
      yield* connection.events
      assert.deepStrictEqual(yield* broken, missing)
      assert.lengthOf(yield* Queue.clear(lists), 1)
    })
  )
})

// A ComfyUI with a class it puts in for one it no longer has.
const Replacing = ComfyClient.layerFromConnection.pipe(
  Layer.provideMerge(
    fakeComfyNodeWith({
      objectInfo: {
        ...Samples.objectInfo,
        ImageScaleToMaxDimension: {
          name: "ImageScaleToMaxDimension",
          input: {
            required: {
              image: ["IMAGE"],
              upscale_method: [["area", "lanczos"]],
              largest_size: ["INT", { default: 512, min: 0, max: 16384 }]
            }
          },
          output: ["IMAGE"]
        }
      }
    })
  )
)

layer(Replacing, { buildPerTest: true })("A template with a class ComfyUI has replaced", (test) => {
  const old = {
    "1": load("cat.png"),
    "2": node("ResizeImagesByLongerEdge", { images: ["1", 0], longer_edge: 512 }, "Resize"),
    "3": save(["2", 0])
  }

  test.effect("is of the node ComfyUI runs, with that one's inputs", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const description = yield* comfy("DescribeTemplate", { source: inline(old) })
      assert.deepStrictEqual(addressesOf(description), [
        "1.image",
        "2.upscale_method",
        "2.largest_size",
        "3.filename_prefix"
      ])
      yield* Stream.runDrain(comfy("RunTemplate", { source: inline(old), params: { "Resize.largest_size": 256 } }))
      assert.deepStrictEqual((yield* lastPost).prompt["2"], {
        class_type: "ImageScaleToMaxDimension",
        inputs: { image: ["1", 0], largest_size: 256, upscale_method: "lanczos" },
        _meta: { title: "Resize" }
      })
    })
  )

  test.effect("is refused with an input of the old one, or a class without a replacement there", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const problems = (workflow: ApiWorkflow.ApiWorkflow, params: Inputs) =>
        problemsOf(Stream.runDrain(comfy("RunTemplate", { source: inline(workflow), params })))
      assert.deepStrictEqual(yield* problems(old, { "2.longer_edge": 256 }), [
        "UnknownName 2.longer_edge, near nothing"
      ])
      // Its replacement, BatchImagesNode, is not there either.
      assert.deepStrictEqual(yield* problems({ ...old, "4": node("ImageBatch"), "5": node("Unheard") }, {}), [
        "UnknownNodeClass 4: ImageBatch",
        "UnknownNodeClass 5: Unheard"
      ])
    })
  )

  test.effect("is refused in the editor's format, with the name of the class that ComfyUI puts in", () =>
    Effect.gen(function* () {
      const classes = ["ResizeImagesByLongerEdge", "ImageBatch", "Unheard"]
      const source = inline({ nodes: Array.map(classes, (type, index) => ({ id: index + 1, type })), links: [] })
      const named = (comfy: ComfyClient.ComfyClient["Service"]) =>
        comfy("DescribeTemplate", { source }).pipe(
          Effect.as([]),
          Effect.catchTag("ConversionFailed", ({ problems }) =>
            Effect.succeed(Array.map(problems, (problem) => ("closest" in problem ? problem.closest : undefined)))
          )
        )
      assert.deepStrictEqual(yield* named(yield* client), [["ImageScaleToMaxDimension"], [], []])
      const { comfy } = yield* Network.through(Network.only("/api/node_replacements", Network.proxyError(500)))
      assert.deepStrictEqual(yield* named(comfy), [[], [], []])
    })
  )
})

// -----------------------------------------------------------------------------
// Running a template
// -----------------------------------------------------------------------------

// A ComfyUI with a class that takes a list in a link's place, beside an image.
const Arranging = ComfyClient.layerFromConnection.pipe(
  Layer.provideMerge(
    fakeComfyNodeWith({
      objectInfo: {
        ...Samples.objectInfo,
        Arrange: {
          name: "Arrange",
          input: { required: { image: ["IMAGE"], boxes: ["ARRAY", {}] } },
          output: [],
          output_node: true
        }
      }
    })
  )
)
const arranging = inline({ "1": load("cat.png", "Photo"), "2": node("Arrange", { image: ["1", 0] }, "Arrange") })

layer(Arranging, { buildPerTest: true })("RunTemplate", (test) => {
  test.effect.each<
    readonly [
      what: string,
      run: Run,
      inputs: Readonly<Record<string, Inputs>>,
      targets: ReadonlyArray<string> | undefined
    ]
  >([
    [
      "values by declared name and title, and the seed as it is",
      {
        source: inline(txt2img),
        settings: { params: { prompt: { input: "Positive.text" } } },
        params: { prompt: "a dog", "KSampler.steps": 12 }
      },
      { "3": { steps: 12, seed: 156680208700286 }, "6": { text: "a dog" }, "7": { text: "blurry" } },
      undefined
    ],
    [
      "a saved workflow, by the names it gives its inputs",
      { source: saved("txt2img.json"), params: { prompt: "a dog" } },
      { "3": { seed: 156680208700286 }, "6": { text: "a dog" } },
      undefined
    ],
    [
      "one in the editor's format, with a node in a subgraph",
      { source: inline(Samples.subgraphEditor), params: { "2:4.scale_by": 1.5 } },
      { "2:4": { scale_by: 1.5 } },
      undefined
    ],
    ["the outputs asked for, by title or id", { source: inline(upscale), outputs: ["Big", "4"] }, {}, ["3", "4"]],
    [
      "the name ComfyUI gives an uploaded file",
      { source: inline(upscale), uploads: { "Photo.image": file("cat.png") } },
      { "1": { image: "cat (1).png" } },
      undefined
    ],
    [
      "an uploaded file in place of one the server lacks",
      { source: inline({ ...upscale, "1": load("bird.png", "Photo") }), uploads: { "Photo.image": file("bird.png") } },
      { "1": { image: "bird.png" } },
      undefined
    ],
    [
      "a model in place of one the server lacks",
      { source: inline(elsewhere), params: { "Model.ckpt_name": model } },
      { "4": { ckpt_name: model } },
      undefined
    ],
    [
      "a list in a link's place, with an upload too",
      {
        source: arranging,
        params: { "Arrange.boxes": [{ desc: "a cat" }] },
        uploads: { "Photo.image": file("new.png") }
      },
      { "1": { image: "new.png" }, "2": { boxes: { __value__: [{ desc: "a cat" }] } } },
      undefined
    ],
    [
      "a leftover node with a model the server lacks",
      { source: inline({ ...upscale, "9": node("CheckpointLoaderSimple", { ckpt_name: "gone.safetensors" }) }) },
      { "9": { ckpt_name: "gone.safetensors" } },
      undefined
    ],
    [
      "a branch without its values, when another is asked for, with an upload too",
      {
        source: inline({
          ...upscale,
          "8": node("ImageScaleBy", { image: ["1", 0] }),
          "9": save(["8", 0], "Unfinished")
        }),
        outputs: ["Big"],
        uploads: { "Photo.image": file("new.png") }
      },
      { "1": { image: "new.png" }, "8": { image: ["1", 0] } },
      ["3"]
    ]
  ])("sends %s", ([, run, inputs, targets]) =>
    Effect.gen(function* () {
      const events = yield* Stream.runCollect((yield* client)("RunTemplate", run))
      assert.isTrue(Option.exists(Array.last(events), (event) => ComfySchema.RunEvent.guards.Succeeded(event)))
      const { partial_execution_targets, prompt } = yield* lastPost
      assert.deepStrictEqual(
        Record.map(inputs, (wanted, nodeId) =>
          Record.filter(inputsOf(prompt, nodeId), (_, input) => Record.has(wanted, input))
        ),
        inputs
      )
      assert.deepStrictEqual(partial_execution_targets, targets)
    })
  )

  const uploading = { "Photo.image": file("new.png") }
  const unfinished = { ...upscale, "2": scale({}), "3": save(["2", 0], "Big") }

  test.effect.each<readonly [what: string, run: Run, problems: ReadonlyArray<string>]>([
    [
      "a value and a file its inputs do not take",
      {
        source: inline(upscale),
        params: { "Upscale.scale_by": 100 },
        uploads: { ...uploading, "Upscale.upscale_method": file("b.png") }
      },
      ["AboveMax Upscale.scale_by = 2.scale_by: 100 > 8", "NotUploadable Upscale.upscale_method = 2.upscale_method"]
    ],
    [
      "only an output that misses a link",
      { source: inline(unfinished), outputs: ["Big"], uploads: uploading },
      ["MissingInput 2.image"]
    ],
    ["only an output that misses a list", { source: arranging, uploads: uploading }, ["MissingValue 2.boxes"]],
    ["no output", { source: inline(upscale), outputs: [], uploads: uploading }, ["NoOutputNode"]],
    [
      "an output that is none",
      { source: inline(upscale), outputs: ["Upscale"], uploads: uploading },
      ["UnknownOutput Upscale, near nothing"]
    ],
    [
      "an image the server lacks",
      { source: inline({ ...upscale, "1": load("bird.png") }) },
      ["UnknownChoice 1.image: bird.png, of cat.png, dog.png"]
    ],
    [
      "a model the server lacks, in place of another",
      { source: inline(elsewhere), params: { "4.ckpt_name": "mine.safetensors" } },
      [`UnknownChoice 4.ckpt_name: mine.safetensors, of ${model}, v1-5-pruned-emaonly.safetensors`]
    ],
    [
      "a model the server lacks, given nothing in its place",
      { source: inline(elsewhere), params: { "4.ckpt_name": undefined } },
      [`UnknownChoice 4.ckpt_name: theirs.safetensors, of ${model}, v1-5-pruned-emaonly.safetensors`]
    ],
    [
      "a model by a name that no input has",
      { source: inline(elsewhere), params: { "Model.ckpt": model } },
      [
        `UnknownChoice 4.ckpt_name: theirs.safetensors, of ${model}, v1-5-pruned-emaonly.safetensors`,
        "UnknownName Model.ckpt, near Model.ckpt_name"
      ]
    ]
  ])("refuses %s before it uploads or queues anything", ([, run, problems]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* problemsOf(Stream.runDrain((yield* client)("RunTemplate", run))), problems)
      assert.deepStrictEqual([yield* uploads, yield* posts], [[], []])
    })
  )

  test.effect("reports the workflow it queued when asked to", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const queued = (withWorkflow: boolean | undefined) =>
        Effect.map(
          Stream.runCollect(comfy("RunTemplate", { source: inline(upscale), uploads: uploading, withWorkflow })),
          (events) => Array.filter(events, (event) => ComfySchema.RunEvent.guards.Queued(event))
        )
      const [reported] = yield* queued(true)
      assert.deepStrictEqual(reported?.workflow, (yield* lastPost).prompt)
      const [silent] = yield* queued(undefined)
      assert.isDefined(silent)
      assert.notProperty(silent, "workflow")
    })
  )

  test.effect("reports the ids of the outputs it was asked for, unless it was all of them", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const reported = yield* Effect.forEach([["Big", "4"], undefined], (outputs) =>
        Stream.runCollect(comfy("RunTemplate", { source: inline(upscale), uploads: uploading, outputs }))
      )
      const [some, all] = Array.map(reported, (events) =>
        Array.filter(events, (event) => ComfySchema.RunEvent.guards.Queued(event))
      )
      assert.deepStrictEqual(
        Array.map(some ?? [], (event) => event.outputs),
        [["3", "4"]]
      )
      assert.lengthOf(all ?? [], 1)
      assert.notProperty(all?.[0], "outputs")
    })
  )

  test.effect("uploads and queues nothing again for the id of a prompt ComfyUI has", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const promptId = yield* ComfySchema.randomPromptId
      const run = Stream.runDrain(comfy("RunTemplate", { source: inline(upscale), uploads: uploading, promptId }))
      yield* run
      yield* run
      assert.lengthOf(yield* uploads, 1)
      assert.lengthOf(yield* posts, 1)
    })
  )
})

layer(FakeComfyNode, { buildPerTest: true })("The seeds of a run of a template", (test) => {
  // The client reads the Random it draws from when it is made.
  const counting = Effect.gen(function* () {
    const draws = MutableRef.make(0)
    const drawn = () => MutableRef.updateAndGet(draws, (count) => count + 1)
    const { comfy } = yield* Effect.provideService(Network.through(Network.passes), Random.Random, {
      nextIntUnsafe: () => drawn(),
      nextDoubleUnsafe: () => drawn() / 4
    })
    return { comfy, draws: Effect.sync(() => MutableRef.getAndSet(draws, 0)) }
  })

  test.effect.each<readonly [what: string, uploads: Run["uploads"]]>([
    ["without uploads", undefined],
    ["with one", { "Photo.image": file("new.png") }]
  ])("are drawn once, as they are sent, %s", ([, files]) =>
    Effect.gen(function* () {
      const { comfy, draws } = yield* counting
      const source = inline({ ...txt2img, "10": load("cat.png", "Photo"), "11": save(["10", 0]) })
      yield* Stream.runDrain(comfy("RunTemplate", { source, uploads: files }))
      assert.deepStrictEqual([yield* lastSeed, yield* draws], [156680208700286, 0])
      yield* Stream.runDrain(comfy("RunTemplate", { source, uploads: files, randomizeSeeds: true }))
      assert.notStrictEqual(yield* lastSeed, 156680208700286)
      assert.strictEqual(yield* draws, 1)
    })
  )
})

// -----------------------------------------------------------------------------
// The workflow in a run's files
// -----------------------------------------------------------------------------

// ComfyUI's save nodes write the `extra_pnginfo` a prompt is posted with into
// the files they make, which then open in the editor.
const embedded = Effect.map(lastPost, ({ extra_data: extra }) =>
  Option.flatMap(Option.fromUndefinedOr(extra), (data) => Record.get(data, "extra_pnginfo"))
)

// The widgets' values of some nodes of the workflow in the files, by node.
const embeddedValues = (nodeIds: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const { workflow } = yield* Schema.decodeUnknownEffect(Schema.Struct({ workflow: Schema.Unknown }))(
      Option.getOrUndefined(yield* embedded)
    )
    const { nodes } = yield* EditorWorkflow.decode(workflow)
    return Record.fromEntries(
      Array.flatMap(nodes, (each) =>
        Array.contains(nodeIds, `${each.id}`) ? [[`${each.id}`, each.widgets_values] as const] : []
      )
    )
  }).pipe(Effect.orDie)

// txt2img with one PrimitiveNode that feeds both of its texts.
const sharedText = Effect.map(EditorWorkflow.decode(txt2imgEditor), (editor) =>
  inline({
    ...editor,
    nodes: [
      ...Array.map(editor.nodes, (each) =>
        each.type === "CLIPTextEncode"
          ? {
              ...each,
              inputs: [
                ...(each.inputs ?? []),
                { name: "text", type: "STRING", widget: { name: "text" }, link: 90 + Number(each.id) }
              ]
            }
          : each
      ),
      { id: 90, type: "PrimitiveNode", widgets_values: ["a cat"], outputs: [{ name: "STRING", type: "STRING" }] }
    ],
    links: [...(editor.links ?? []), [96, 90, 0, 6, 1, "STRING"], [97, 90, 0, 7, 1, "STRING"]]
  })
)

layer(Env, { buildPerTest: true })("The workflow a template's run gives ComfyUI to save", (test) => {
  test.effect.each<readonly [what: string, run: Run, values: Readonly<Record<string, unknown>>]>([
    [
      "a value that was set",
      { source: inline(txt2imgEditor), params: { "Positive.text": "a fox" } },
      { "6": ["a fox"] }
    ],
    [
      "the name ComfyUI gave an uploaded file, and a value in a subgraph",
      {
        source: inline(Samples.subgraphEditor),
        uploads: { "Photo.image": file("cat.png") },
        params: { "2:4.scale_by": 1.5 }
      },
      { "1": ["cat (1).png", "image"], "2": [1.5] }
    ],
    [
      "a model in place of one the server lacks",
      { source: inline(elsewhereEditor), params: { "4.ckpt_name": model } },
      { "4": [model] }
    ]
  ])("holds %s", ([, run, values]) =>
    Effect.gen(function* () {
      yield* Stream.runDrain((yield* client)("RunTemplate", run))
      assert.deepStrictEqual(yield* embeddedValues(Record.keys(values)), values)
    })
  )

  test.effect("is the template's own when nothing is set, and holds the seed that was drawn", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const source = inline(txt2imgEditor)
      yield* Stream.runDrain(comfy("RunTemplate", { source }))
      assert.deepStrictEqual(yield* embedded, Option.some({ workflow: txt2imgEditor }))
      yield* Stream.runDrain(comfy("RunTemplate", { source, randomizeSeeds: true, extraData: { tag: "t-1" } }))
      const seed = yield* lastSeed
      assert.notStrictEqual(seed, 156680208700286)
      const { "3": values } = yield* embeddedValues(["3"])
      assert.strictEqual(Array.isArray(values) ? values[0] : values, seed)
      assert.strictEqual((yield* lastPost).extra_data?.["tag"], "t-1")
    })
  )

  test.effect.each<readonly [what: string, run: Run, extraData: Inputs | undefined]>([
    [
      "the caller gives its own",
      { source: inline(txt2imgEditor), extraData: { extra_pnginfo: { workflow: { nodes: [] } } } },
      { extra_pnginfo: { workflow: { nodes: [] } } }
    ],
    [
      "the caller says there is none",
      { source: inline(txt2imgEditor), extraData: { extra_pnginfo: {} } },
      { extra_pnginfo: {} }
    ],
    // ComfyUI saves the prompt itself, and that is all there is of this one.
    ["the template is in the API format", { source: inline(txt2img) }, undefined]
  ])("is left out when %s", ([, run, extraData]) =>
    Effect.gen(function* () {
      yield* Stream.runDrain((yield* client)("RunTemplate", run))
      assert.deepStrictEqual((yield* lastPost).extra_data, extraData)
    })
  )

  test.effect("is left out when it cannot hold the values, and the run goes on", () =>
    Effect.gen(function* () {
      const source = yield* sharedText
      yield* Stream.runDrain((yield* client)("RunTemplate", { source, params: { "6.text": "a fox" } }))
      const { prompt } = yield* lastPost
      assert.deepStrictEqual([inputsOf(prompt, "6")["text"], inputsOf(prompt, "7")["text"]], ["a fox", "a cat"])
      assert.deepStrictEqual(yield* embedded, Option.none())
    })
  )
})
