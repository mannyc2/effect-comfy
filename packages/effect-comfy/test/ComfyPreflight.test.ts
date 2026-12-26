/**
 * `ComfyPreflight` against the fake ComfyUI: what it finds that only a server
 * knows (its classes, model files and input files), what it shares with
 * `Graph.validate`, what it asks the server, and, against the node classes
 * of each recorded ComfyUI, what ComfyUI ran and refused.
 */
import { NodeServices, NodeSocket } from "@effect/platform-node"
import { assert, describe, it, layer } from "@effect/vitest"
import { Array, Context, Effect, Layer, Queue, Record, Schema, String } from "effect"
import { FetchHttpClient } from "effect/http"
import { Graph } from "../src/graph/index.ts"
import { ComfyClient, ComfyConnection, ComfyError, ComfyPreflight } from "../src/index.ts"
import { ComfyBackends, ComfyPool, PoolRouting } from "../src/pool/index.ts"
import { FakeComfy, Samples } from "../src/testing/index.ts"
import { ApiWorkflow, Template } from "../src/workflow/index.ts"
import { nodeHttpServer } from "./FakeComfyNode.ts"
import * as Nodes from "./fixtures/nodes.ts"
import * as Recording from "./recorded/Recording.ts"

const { Problem } = ComfyPreflight
const { Closest } = Template.Choices.cases

type Inputs = Readonly<Record<string, unknown>>

const node = (classType: string, inputs: Inputs = {}) => ({ class_type: classType, inputs })

const withCheckpoint = (ckpt_name: string): ApiWorkflow.ApiWorkflow => ({
  ...Samples.txt2img,
  "4": node("CheckpointLoaderSimple", { ckpt_name })
})

const withImage = (image: string): ApiWorkflow.ApiWorkflow => ({
  ...Samples.upscale,
  "1": node("LoadImage", { image })
})

const tagsOf = ({ problems }: ComfyPreflight.Report) => Array.map(problems, ({ _tag: tag }) => tag)

const textsOf = ({ problems }: ComfyPreflight.Report) =>
  Array.map(problems, (problem) => ComfyPreflight.describeProblem(problem))

// Runs `effect` with the client of a fake ComfyUI of its own.
const against =
  (options: FakeComfy.Options) =>
  <A, E>(effect: Effect.Effect<A, E, ComfyClient.ComfyClient>) =>
    Effect.scoped(
      Effect.flatMap(Layer.build(Layer.fresh(FakeComfy.layerClientWith(options))), (context) =>
        Effect.provideContext(effect, context)
      )
    )

// The samples' classes and one more, whose class sends `definition`.
const withClass = (name: string, definition: Inputs): FakeComfy.Options => ({
  objectInfo: { ...Samples.objectInfo, [name]: { name, input: {}, output: [], ...definition } }
})

// -----------------------------------------------------------------------------
// One workflow
// -----------------------------------------------------------------------------

layer(FakeComfy.layerClient)("ComfyPreflight.check", (test) => {
  test.effect.each<
    readonly [
      what: string,
      workflow: ApiWorkflow.ApiWorkflow,
      problems: ReadonlyArray<ComfyPreflight.Problem>,
      texts: ReadonlyArray<string>
    ]
  >([
    ["a workflow that makes an image", Samples.txt2img, [], []],
    ["a workflow that reads one", Samples.upscale, [], []],
    [
      "a class it lacks, near one by name",
      { ...Samples.txt2img, "3": node("KSamplr") },
      [Problem.cases.UnknownNodeClass.make({ nodeId: "3", classType: "KSamplr", closest: ["KSampler"] })],
      [`Node 3 is a KSamplr, which this server does not have. Did you mean "KSampler"?`]
    ],
    [
      "a class it lacks, near one by title",
      { ...Samples.txt2img, "10": node("LoadCheckpoint") },
      [
        Problem.cases.UnknownNodeClass.make({
          nodeId: "10",
          classType: "LoadCheckpoint",
          closest: ["CheckpointLoaderSimple"]
        })
      ],
      [`Node 10 is a LoadCheckpoint, which this server does not have. Did you mean "CheckpointLoaderSimple"?`]
    ],
    // It may be an output node, so nothing is said of having none.
    [
      "a class it lacks, near none",
      { "5": Samples.txt2img["5"], "6": node("SaveAnimatedGIF") },
      [Problem.cases.UnknownNodeClass.make({ nodeId: "6", classType: "SaveAnimatedGIF", closest: [] })],
      [
        "Node 6 is a SaveAnimatedGIF, which this server does not have. Install the custom node that provides it, or remove node 6. If it is installed, ComfyUI's log says why it does not work."
      ]
    ],
    [
      "a model file it lacks, near one it has",
      withCheckpoint("sd_xl_base.safetensors"),
      [
        Problem.cases.MissingModel.make({
          nodeId: "4",
          classType: "CheckpointLoaderSimple",
          input: "ckpt_name",
          file: "sd_xl_base.safetensors",
          choices: Closest.make({ choices: ["sd_xl_base_1.0.safetensors"] }),
          folder: "checkpoints"
        })
      ],
      [
        `Node 4 (CheckpointLoaderSimple)'s ckpt_name is "sd_xl_base.safetensors", a model file the server does not have in its checkpoints folder. Did you mean "sd_xl_base_1.0.safetensors"?`
      ]
    ],
    [
      "a model file it lacks, near none",
      withCheckpoint("zzz.ckpt"),
      [
        Problem.cases.MissingModel.make({
          nodeId: "4",
          classType: "CheckpointLoaderSimple",
          input: "ckpt_name",
          file: "zzz.ckpt",
          choices: Template.Choices.cases.All.make({
            choices: ["sd_xl_base_1.0.safetensors", "v1-5-pruned-emaonly.safetensors"]
          }),
          folder: "checkpoints"
        })
      ],
      [
        `Node 4 (CheckpointLoaderSimple)'s ckpt_name is "zzz.ckpt", a model file the server does not have in its checkpoints folder. Put the file in the server's checkpoints folder, or use one it has.`
      ]
    ],
    [
      "an image its input folder lacks",
      withImage("cats.png"),
      [
        Problem.cases.MissingInputFile.make({
          nodeId: "1",
          classType: "LoadImage",
          input: "image",
          file: "cats.png",
          choices: Closest.make({ choices: ["cat.png"] })
        })
      ],
      [
        `Node 1 (LoadImage)'s image is "cats.png", which is not in the server's input folder. Did you mean "cat.png"? Upload the file (UploadImage) before queueing the workflow.`
      ]
    ],
    [
      "no output node",
      { "5": Samples.txt2img["5"] },
      [Problem.cases.NoOutputNode.make({})],
      [
        "The workflow has no output node, one that saves or shows a result (such as SaveImage or PreviewImage), so ComfyUI would run nothing and refuses it. Add one, linked to the result to keep."
      ]
    ]
  ])("finds %s", ([, workflow, problems, texts]) =>
    Effect.gen(function* () {
      const report = yield* ComfyPreflight.check(workflow)
      assert.deepStrictEqual(report, { problems })
      assert.deepStrictEqual(textsOf(report), texts)
    })
  )

  test.effect("finds an entry that is not a node", () =>
    Effect.gen(function* () {
      const report = yield* ComfyPreflight.check({ ...Samples.txt2img, "10": { inputs: {} } })
      assert.deepStrictEqual(tagsOf(report), ["MalformedNode"])
      assert.match(textsOf(report)[0] ?? "", /^Node 10 is not a ComfyUI node: [^]*class_type/u)
    })
  )

  // The list has the files at the top of the input folder; ComfyUI also takes these.
  test.effect.each<readonly [image: string, problems: ReadonlyArray<string>]>([
    ["pets/cat.png", []],
    ["ComfyUI_00001_.png [output]", []],
    ["preview.png [temp]", []],
    ["cat.png [input]", []],
    ["bird.png [input]", ["MissingInputFile"]]
  ])("checks the image %s as ComfyUI does", ([image, problems]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(tagsOf(yield* ComfyPreflight.check(withImage(image))), problems)
    })
  )

  test.effect.each<readonly [what: string, workflow: ApiWorkflow.ApiWorkflow, problems: ReadonlyArray<string>]>([
    ["a model in a folder, which its list would name", withCheckpoint("pets/cat.ckpt"), ["MissingModel"]],
    [
      "a list for an input of one choice, which only a server's definitions tell",
      {
        "1": node("LoadImage", { image: "cat.png" }),
        "2": node("ImageScaleBy", { image: ["1", 0], upscale_method: { __value__: ["area"] }, scale_by: 2 }),
        "3": node("SaveImage", { images: ["2", 0], filename_prefix: "a" })
      },
      ["WrongKind"]
    ]
  ])("does not take %s", ([, workflow, problems]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(tagsOf(yield* ComfyPreflight.check(workflow)), problems)
    })
  )

  test.effect("finds what Graph.validate finds, against the server's definitions", () =>
    Effect.gen(function* () {
      const workflows: ReadonlyArray<ApiWorkflow.ApiWorkflow> = [
        { ...Samples.txt2img, "5": node("EmptyLatentImage", { width: 8, height: 512.5, batch_size: "1" }) },
        { ...Samples.txt2img, "8": node("VAEDecode", { samples: ["4", 1], vae: ["4", 5] }) },
        { ...Samples.txt2img, "9": node("SaveImage", { images: ["99", 0], filename_prefix: "ComfyUI" }) },
        { ...Samples.upscale, "2": node("ImageScaleBy", { image: ["2", 0], upscale_method: "cubic", scale_by: 9 }) }
      ]
      const reports = yield* ComfyPreflight.checkAll(workflows)
      const offline = yield* Effect.forEach(workflows, (workflow) =>
        Effect.map(Schema.decodeUnknownEffect(ApiWorkflow.Nodes)(workflow), (nodes) => ({
          problems: Graph.validate(nodes, Nodes)
        }))
      )
      assert.deepStrictEqual<ReadonlyArray<unknown>>(reports, offline)
      assert.deepStrictEqual(
        Array.map(reports, (report) => tagsOf(report)),
        [
          ["BelowMin", "NotInteger", "WrongKind"],
          ["TypeMismatch", "MissingOutput"],
          ["MissingSource"],
          ["UnknownChoice", "AboveMax", "Loop"]
        ]
      )
    })
  )
})

describe("ComfyPreflight.check of what the server gets later or lacks", () => {
  it.effect("takes an image once it is uploaded", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      assert.deepStrictEqual(tagsOf(yield* ComfyPreflight.check(withImage("bird.png"))), ["MissingInputFile"])
      yield* comfy("UploadImage", { image: Samples.png(), filename: "bird.png" })
      assert.deepStrictEqual(yield* ComfyPreflight.check(withImage("bird.png")), { problems: [] })
    }).pipe(against({}))
  )

  const checkpoints = ["sd_xl_base_1.0.safetensors", "v1-5-pruned-emaonly.safetensors"]
  const unlisted = ComfyClient.layerReplacing((comfy) => ({
    ListModels: (payload) =>
      payload.folder === "loras"
        ? Effect.fail(new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) }))
        : comfy("ListModels", payload)
  }))

  it.effect("names no folder for a model file that two could hold", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(textsOf(yield* ComfyPreflight.check(withCheckpoint("sd_xl_base.safetensors"))), [
        `Node 4 (CheckpointLoaderSimple)'s ckpt_name is "sd_xl_base.safetensors", a model file the server does not have. Did you mean "sd_xl_base_1.0.safetensors"?`
      ])
    }).pipe(against({ models: { checkpoints, unet: checkpoints, loras: [] } }))
  )

  it.effect("names no folder for a model file when one cannot be listed", () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(unlisted)
      const report = yield* Effect.provideContext(ComfyPreflight.check(withCheckpoint("zzz.ckpt")), context)
      assert.deepStrictEqual(textsOf(report), [
        `Node 4 (CheckpointLoaderSimple)'s ckpt_name is "zzz.ckpt", a model file the server does not have. Put the file in the server's model folder, or use one it has.`
      ])
    }).pipe(Effect.scoped, against({ models: { checkpoints, loras: [] } }))
  )

  // To name the nearest, it asks for every class the server has.
  it.effect("names a class it lacks when another has a definition of the wrong types", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      assert.deepStrictEqual(textsOf(yield* ComfyPreflight.check({ ...Samples.upscale, "10": node("KSamplr") })), [
        `Node 10 is a KSamplr, which this server does not have. Did you mean "KSampler"?`
      ])
      assert.deepStrictEqual(Record.keys(yield* comfy("GetObjectInfo", {})), [
        ...Record.keys(Samples.objectInfo),
        "Odd"
      ])
    }).pipe(
      against(
        withClass("Odd", { description: ["Fixture text"], output: "IMAGE", output_is_list: false, api_node: "yes" })
      )
    )
  )
})

// -----------------------------------------------------------------------------
// ComfyUI's own classes
// -----------------------------------------------------------------------------

describe("ComfyPreflight.check of a class of ComfyUI's own that checks a choice itself", () => {
  const latents = ["old.latent"]

  it.effect.each<
    readonly [
      classType: string,
      input: string,
      choices: ReadonlyArray<string>,
      value: string,
      found: ReadonlyArray<string>
    ]
  >([
    // The choices of a CustomCombo are typed into the node, and its definition has none.
    ["CustomCombo", "choice", [], "9:16", []],
    ["SelectModelDevice", "device", ["default", "cpu"], "gpu:1", []],
    ["SelectCLIPDevice", "device", ["default", "cpu"], "gpu:1", []],
    ["SelectVAEDevice", "device", ["default"], "gpu:1", []],
    ["ModelAttentionBackend", "attention", ["pytorch attention"], "xformers", []],
    ["LoadLatent", "latent", latents, "latents/ComfyUI_00001_.latent [output]", []],
    ["LoadLatent", "latent", latents, "new.latent", ["MissingInputFile"]],
    ["LoadLatent", "latent", [], "new.latent", ["MissingInputFile"]],
    ["SomeoneElsesNode", "device", ["default", "cpu"], "gpu:1", ["UnknownChoice"]]
  ])("takes what %s takes for its %s: with %j, %s", ([classType, input, options, value, found]) =>
    Effect.gen(function* () {
      const report = yield* ComfyPreflight.check({ ...Samples.txt2img, "10": node(classType, { [input]: value }) })
      assert.deepStrictEqual(tagsOf(report), found)
    }).pipe(against(withClass(classType, { input: { required: { [input]: ["COMBO", { options }] } } })))
  )
})

describe("ComfyPreflight.check of a class ComfyUI has replaced", () => {
  const controlNets = { control_net_name: ["COMBO", { options: ["canny.safetensors"] }] }
  const Now: FakeComfy.Options = {
    models: { controlnet: ["canny.safetensors"] },
    objectInfo: {
      ...Samples.objectInfo,
      ControlNetLoader: { name: "ControlNetLoader", input: { required: controlNets }, output: ["CONTROL_NET"] },
      Load3D: { name: "Load3D", input: { required: { width: ["INT"] } }, output: ["IMAGE"] },
      Pair: { name: "Pair", input: {}, output: ["MASK", "IMAGE"] }
    },
    nodeReplacements: {
      ...FakeComfy.nodeReplacements,
      OldLoader: [{ new_node_id: "Pair", old_node_id: "OldLoader", output_mapping: [{ new_idx: 1, old_idx: 0 }] }]
    }
  }

  it.effect.each<readonly [what: string, nodes: ApiWorkflow.ApiWorkflow, texts: ReadonlyArray<string>]>([
    ["runs as another", { "10": node("T2IAdapterLoader", { t2i_adapter_name: "canny.safetensors" }) }, []],
    [
      "has a model file the server lacks",
      { "10": node("T2IAdapterLoader", { t2i_adapter_name: "depth.pth" }) },
      [
        `Node 10 (ControlNetLoader)'s control_net_name is "depth.pth", a model file the server does not have in its controlnet folder. Put the file in the server's controlnet folder, or use one it has.`
      ]
    ],
    [
      "has its outputs in another order",
      { "10": node("OldLoader"), "11": node("SaveImage", { images: ["10", 0], filename_prefix: "a" }) },
      []
    ],
    // ComfyUI gives the new node none of the old one's inputs, then refuses it.
    [
      "loses its inputs",
      { "10": node("Load3DAnimation", { width: 512 }) },
      [
        "Node 10 (Load3D) requires width, which it neither links nor gives a value. Link it to another node's output or give it a value."
      ]
    ],
    [
      "has another in its place that the server lacks",
      { "10": node("ImageBatch") },
      [
        "Node 10 is a ImageBatch, which this server does not have. Install the custom node that provides it, or remove node 10. If it is installed, ComfyUI's log says why it does not work."
      ]
    ]
  ])("checks the node ComfyUI makes of it: one that %s", ([, nodes, texts]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(textsOf(yield* ComfyPreflight.check({ ...Samples.txt2img, ...nodes })), texts)
    }).pipe(against(Now))
  )
})

// -----------------------------------------------------------------------------
// Several workflows, and failing
// -----------------------------------------------------------------------------

layer(FakeComfy.layerClient)("ComfyPreflight.checkAll", (test) => {
  test.effect("gives a report for each workflow, in order, as check gives it", () =>
    Effect.gen(function* () {
      const workflows = [withImage("bird.png"), Samples.txt2img, withCheckpoint("sd_xl_base.safetensors")]
      const reports = yield* ComfyPreflight.checkAll(workflows)
      assert.deepStrictEqual(
        Array.map(reports, (report) => tagsOf(report)),
        [["MissingInputFile"], [], ["MissingModel"]]
      )
      assert.deepStrictEqual(reports, yield* Effect.forEach(workflows, (workflow) => ComfyPreflight.check(workflow)))
      assert.deepStrictEqual(yield* ComfyPreflight.checkAll([]), [])
    })
  )

  test.effect.each<
    readonly [what: string, workflows: ReadonlyArray<ApiWorkflow.ApiWorkflow>, questions: ReadonlyArray<string>]
  >([
    [
      "only for the classes, when nothing is missing",
      [Samples.upscale, Samples.upscale],
      ["GetObjectInfo ImageScaleBy", "GetObjectInfo LoadImage", "GetObjectInfo SaveImage"]
    ],
    [
      "for what it has instead, when something is",
      [
        { "3": node("KSamplr"), "4": node("CheckpointLoaderSimple", { ckpt_name: "gone.safetensors" }) },
        { "3": node("KSamplr"), "5": node("CheckpointLoaderSimple", { ckpt_name: "lost.safetensors" }) }
      ],
      [
        "GetNodeReplacements",
        "GetObjectInfo CheckpointLoaderSimple",
        "GetObjectInfo KSamplr",
        "ListModelFolders",
        "ListModels checkpoints",
        "ListModels embeddings",
        "ListModels loras",
        "ListModels vae",
        "SearchNodes"
      ]
    ]
  ])("asks the server once, however many workflows there are, %s", ([, workflows, questions]) =>
    Effect.gen(function* () {
      const asked = yield* Queue.unbounded<string>()
      const noting = ComfyClient.layerReplacing((comfy) => ({
        GetNodeReplacements: () =>
          Effect.andThen(Queue.offer(asked, "GetNodeReplacements"), comfy("GetNodeReplacements")),
        GetObjectInfo: (payload) =>
          Effect.andThen(Queue.offer(asked, `GetObjectInfo ${payload.nodeClass}`), comfy("GetObjectInfo", payload)),
        ListModelFolders: () => Effect.andThen(Queue.offer(asked, "ListModelFolders"), comfy("ListModelFolders")),
        ListModels: (payload) =>
          Effect.andThen(Queue.offer(asked, `ListModels ${payload.folder}`), comfy("ListModels", payload)),
        SearchNodes: (payload) => Effect.andThen(Queue.offer(asked, "SearchNodes"), comfy("SearchNodes", payload))
      }))
      yield* Effect.provideContext(ComfyPreflight.checkAll(workflows), yield* Layer.build(noting))
      assert.deepStrictEqual(Array.sort(yield* Queue.clear(asked), String.Order), questions)
    })
  )
})

layer(FakeComfy.layerClient)("ComfyPreflight's checks that fail", (test) => {
  const message = `Node 1 (LoadImage)'s image is "bird.png", which is not in the server's input folder. Upload the file (UploadImage) before queueing the workflow.`

  test.effect("pass workflows with nothing wrong", () =>
    Effect.gen(function* () {
      yield* ComfyPreflight.checkOrFail(Samples.txt2img)
      yield* ComfyPreflight.checkAllOrFail([Samples.txt2img, Samples.upscale])
      yield* ComfyPreflight.checkAllOrFail([])
    })
  )

  test.effect("fail with the report of a workflow", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(ComfyPreflight.checkOrFail(withImage("bird.png")))
      assert.instanceOf(error, ComfyPreflight.PreflightFailed)
      assert.deepStrictEqual(error.reports, [yield* ComfyPreflight.check(withImage("bird.png"))])
      assert.strictEqual(error.message, message)
    })
  )

  test.effect("fail with every report, and say which workflow a problem is in", () =>
    Effect.gen(function* () {
      const workflows = [Samples.txt2img, withImage("bird.png")]
      const error = yield* Effect.flip(ComfyPreflight.checkAllOrFail(workflows))
      assert.instanceOf(error, ComfyPreflight.PreflightFailed)
      assert.deepStrictEqual<ReadonlyArray<unknown>>(error.reports, yield* ComfyPreflight.checkAll(workflows))
      assert.strictEqual(error.message, `Workflow 2: ${message}`)
    })
  )

  // Both took a list before 0.0.5.
  test.effect("do not compile with a list where one workflow goes, nor pass it when nothing checks types", () =>
    Effect.gen(function* () {
      // @ts-expect-error several workflows go to `checkAll`
      const report = yield* ComfyPreflight.check([Samples.txt2img, Samples.upscale])
      assert.deepStrictEqual(tagsOf(report), ["MalformedNode", "MalformedNode"])
      // @ts-expect-error several workflows go to `checkAllOrFail`
      const error = yield* Effect.flip(ComfyPreflight.checkOrFail([Samples.txt2img]))
      assert.instanceOf(error, ComfyPreflight.PreflightFailed)
    })
  )
})

// -----------------------------------------------------------------------------
// Through a pool
// -----------------------------------------------------------------------------

const backendWith = (options: FakeComfy.Options) =>
  Effect.map(Layer.build(FakeComfy.layerWith(options).pipe(Layer.provide(nodeHttpServer))), (context) => ({
    connection: { baseUrl: Context.get(context, ComfyConnection.ComfyConnection).baseUrl }
  }))

const TwoBackends = Layer.unwrap(
  Effect.gen(function* () {
    const backends = {
      "gpu-0": yield* backendWith({ objectInfo: Record.remove(Samples.objectInfo, "LoadImage") }),
      "gpu-1": yield* backendWith({})
    }
    return ComfyPool.layerComfyClient().pipe(
      Layer.provide(ComfyBackends.layer(backends, { healthCheckInterval: false }))
    )
  })
).pipe(Layer.provide(Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)))

layer(TwoBackends)("ComfyPreflight through a pool", (test) => {
  test.effect("takes a class that one backend has, and checks against one when the call names it", () =>
    Effect.gen(function* () {
      const check = ComfyPreflight.check(Samples.upscale)
      assert.deepStrictEqual(yield* check, { problems: [] })
      assert.deepStrictEqual(tagsOf(yield* PoolRouting.withBackend(check, "gpu-0")), ["UnknownNodeClass"])
      assert.deepStrictEqual(yield* PoolRouting.withBackend(check, "gpu-1"), { problems: [] })
    })
  )
})

// -----------------------------------------------------------------------------
// Against recorded ComfyUIs
// -----------------------------------------------------------------------------

const Prompt = Schema.Record(Schema.String, Schema.Unknown)

// A recording, and the fake ComfyUI with the recorded ComfyUI's node classes.
const recordedLayer = (version: string) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const recording = yield* Recording.Recording
      const objectInfo = yield* Schema.decodeUnknownEffect(Prompt)(yield* recording.objectInfo)
      return FakeComfy.layerClientWith({ objectInfo })
    })
  ).pipe(Layer.provideMerge(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer))))

// The body of a request that ComfyUI refused.
const RefusedBody = Schema.Struct({
  request: Schema.Struct({ body: Schema.Struct({ value: Schema.Struct({ prompt: Prompt }) }) })
})

for (const version of Recording.recorded) {
  layer(recordedLayer(version))(`ComfyPreflight against ComfyUI ${version}'s classes`, (test) => {
    test.effect("finds nothing wrong with the prompts ComfyUI ran", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        const ran = yield* Effect.forEach(recording.manifest.scenarios, (scenario) =>
          Effect.map(recording.transcript(scenario), ({ prompts }) => Record.values(prompts))
        )
        const prompts = yield* Schema.decodeUnknownEffect(Schema.NonEmptyArray(Prompt))(Array.flatten(ran))
        const reports = yield* ComfyPreflight.checkAll(prompts)
        assert.deepStrictEqual(
          Array.flatMap(reports, ({ problems }) => problems),
          []
        )
      })
    )

    test.effect("finds what ComfyUI refused in those it refused", () =>
      Effect.gen(function* () {
        const { http } = yield* Recording.Recording
        const refused = Array.filter(http, ({ name }) => String.startsWith(name, "reject "))
        const found = yield* Effect.forEach(refused, (exchange) =>
          Effect.gen(function* () {
            const { request } = yield* Schema.decodeUnknownEffect(RefusedBody)(exchange)
            return [exchange.name, tagsOf(yield* ComfyPreflight.check(request.body.value.prompt))] as const
          })
        )
        assert.deepStrictEqual(Record.fromEntries(found), {
          "reject an unknown node class": ["UnknownNodeClass"],
          "reject no output node": ["NoOutputNode"],
          "reject values out of range or not among the choices": ["BelowMin", "UnknownChoice", "UnknownOption"],
          "reject a required input missing": ["MissingInput"],
          "reject a link to a node that is not there": ["MissingSource"]
        })
      })
    )
  })
}
