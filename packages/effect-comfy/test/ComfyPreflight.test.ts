/**
 * `ComfyPreflight` against the fake ComfyUI: what it finds that only a server
 * knows (its classes, model files and input files), what it shares with
 * `Graph.validate`, what it asks the server, and, against the node classes
 * of each recorded ComfyUI, what ComfyUI ran and refused.
 */
import { NodeServices, NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Exit, Layer, Record, Ref, Schema, String } from "effect"
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http"
import { Graph } from "../src/graph/index.ts"
import { ComfyClient, ComfyConnection, ComfyPreflight } from "../src/index.ts"
import { ComfyBackends, ComfyPool, PoolRouting } from "../src/pool/index.ts"
import { FakeComfy, Samples } from "../src/testing/index.ts"
import { ApiWorkflow, Template } from "../src/workflow/index.ts"
import { nodeHttpServer } from "./FakeComfyNode.ts"
import * as Nodes from "./fixtures/nodes.ts"
import * as Recording from "./recorded/Recording.ts"

const { Problem } = ComfyPreflight

const tagsOf = (report: ComfyPreflight.Report) => Array.map(report.problems, ({ _tag: tag }) => tag)

const node = (classType: string, inputs: Readonly<Record<string, unknown>>) => ({ class_type: classType, inputs })

// `Samples.txt2img` with node `id`'s inputs changed as `inputs` says.
const changed = (
  workflow: ApiWorkflow.ApiWorkflow,
  id: string,
  classType: string,
  inputs: Readonly<Record<string, unknown>>
): ApiWorkflow.ApiWorkflow => ({ ...workflow, [id]: node(classType, inputs) })

const withCheckpoint = (ckpt_name: string) => changed(Samples.txt2img, "4", "CheckpointLoaderSimple", { ckpt_name })

// A workflow with a class and a model file the server lacks.
const lacking = (seed: number): ApiWorkflow.ApiWorkflow => ({
  "3": node("KSamplr", { seed }),
  "4": node("CheckpointLoaderSimple", { ckpt_name: "sd_xl_base.safetensors" })
})

const withImage = (image: string) => changed(Samples.upscale, "1", "LoadImage", { image })

const checked = (workflow: ApiWorkflow.ApiWorkflow) => ComfyPreflight.check(workflow)

const decodeNodes = Schema.decodeUnknownEffect(Schema.Record(Schema.String, ApiWorkflow.ApiNode))

layer(FakeComfy.layerClient, { buildPerTest: true })("ComfyPreflight", (it) => {
  it.effect("finds nothing wrong with a workflow the server can run", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* checked(Samples.txt2img), { problems: [] })
      assert.deepStrictEqual(yield* checked(Samples.upscale), { problems: [] })
    })
  )

  it.effect("asks for the classes the workflows use, once each", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      yield* ComfyPreflight.checkAll([Samples.txt2img, Samples.upscale, Samples.txt2img])
      const asked = yield* fake.classRequests
      assert.deepStrictEqual(Array.sort(asked, String.Order), [
        "CLIPTextEncode",
        "CheckpointLoaderSimple",
        "EmptyLatentImage",
        "ImageScaleBy",
        "KSampler",
        "LoadImage",
        "SaveImage",
        "VAEDecode"
      ])
    })
  )

  it.effect("reports a class the server lacks, with its classes nearest by name or title", () =>
    Effect.gen(function* () {
      const report = yield* checked({
        ...Samples.txt2img,
        "3": node("KSamplr", {}),
        "10": node("LoadCheckpoint", {}),
        "11": node("NoSuchNode", {})
      })
      assert.deepStrictEqual(report.problems, [
        Problem.cases.UnknownNodeClass.make({ nodeId: "3", classType: "KSamplr", closest: ["KSampler"] }),
        Problem.cases.UnknownNodeClass.make({
          nodeId: "10",
          classType: "LoadCheckpoint",
          closest: ["CheckpointLoaderSimple"]
        }),
        Problem.cases.UnknownNodeClass.make({ nodeId: "11", classType: "NoSuchNode", closest: [] })
      ])
      assert.deepStrictEqual(
        Array.map(report.problems, (problem) => ComfyPreflight.describeProblem(problem)),
        [
          `Node 3 is a KSamplr, which this server does not have. Did you mean "KSampler"?`,
          `Node 10 is a LoadCheckpoint, which this server does not have. Did you mean "CheckpointLoaderSimple"?`,
          "Node 11 is a NoSuchNode, which this server does not have. Install the custom node that provides it, or remove node 11. If it is installed, ComfyUI's log says why it does not work."
        ]
      )
    })
  )

  it.effect("reports a model file the server lacks, with the nearest it has and the folder it goes in", () =>
    Effect.gen(function* () {
      const report = yield* checked(withCheckpoint("sd_xl_base.safetensors"))
      assert.deepStrictEqual(report.problems, [
        Problem.cases.MissingModel.make({
          nodeId: "4",
          classType: "CheckpointLoaderSimple",
          input: "ckpt_name",
          file: "sd_xl_base.safetensors",
          choices: Template.Choices.cases.Closest.make({ choices: ["sd_xl_base_1.0.safetensors"] }),
          folder: "checkpoints"
        })
      ])
      const far = yield* checked(withCheckpoint("zzz.ckpt"))
      assert.deepStrictEqual(
        Array.map(far.problems, (problem) => ComfyPreflight.describeProblem(problem)),
        [
          `Node 4 (CheckpointLoaderSimple)'s ckpt_name is "zzz.ckpt", a model file the server does not have in its checkpoints folder. Put the file in the server's checkpoints folder, or use one it has.`
        ]
      )
    })
  )

  it.effect("reports a file the input folder lacks, and takes one in a subfolder or another folder", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      assert.deepStrictEqual((yield* checked(withImage("cats.png"))).problems, [
        Problem.cases.MissingInputFile.make({
          nodeId: "1",
          classType: "LoadImage",
          input: "image",
          file: "cats.png",
          choices: Template.Choices.cases.Closest.make({ choices: ["cat.png"] })
        })
      ])
      assert.deepStrictEqual(
        Array.map((yield* checked(withImage("bird.png"))).problems, (problem) =>
          ComfyPreflight.describeProblem(problem)
        ),
        [
          `Node 1 (LoadImage)'s image is "bird.png", which is not in the server's input folder. Upload the file (UploadImage) before queueing the workflow.`
        ]
      )
      // The list holds the input folder's own files; ComfyUI also takes these.
      for (const image of ["pets/cat.png", "ComfyUI_00001_.png [output]", "preview.png [temp]", "cat.png [input]"]) {
        assert.deepStrictEqual(yield* checked(withImage(image)), { problems: [] }, image)
      }
      assert.deepStrictEqual(tagsOf(yield* checked(withImage("bird.png [input]"))), ["MissingInputFile"])
      yield* comfy("UploadImage", { image: new Uint8Array([1, 2, 3]), filename: "bird.png" })
      assert.deepStrictEqual(yield* checked(withImage("bird.png")), { problems: [] })
    })
  )

  it.effect("reports an entry that is not a node, and a workflow with no output node", () =>
    Effect.gen(function* () {
      const report = yield* checked({ ...Samples.txt2img, "10": { inputs: {} } })
      assert.deepStrictEqual(tagsOf(report), ["MalformedNode"])
      assert.deepStrictEqual(yield* checked({ "5": Samples.txt2img["5"] }), {
        problems: [Problem.cases.NoOutputNode.make({})]
      })
      // A class the server lacks may be an output node.
      assert.deepStrictEqual(tagsOf(yield* checked({ "5": Samples.txt2img["5"], "6": node("SaveAnimatedGIF", {}) })), [
        "UnknownNodeClass"
      ])
    })
  )

  it.effect("finds what Graph.validate finds, against the server's definitions", () =>
    Effect.gen(function* () {
      const workflows: ReadonlyArray<ApiWorkflow.ApiWorkflow> = [
        changed(Samples.txt2img, "5", "EmptyLatentImage", { width: 8, height: 512.5, batch_size: "1" }),
        changed(Samples.txt2img, "8", "VAEDecode", { samples: ["4", 1], vae: ["4", 5] }),
        changed(Samples.txt2img, "9", "SaveImage", { images: ["99", 0], filename_prefix: "ComfyUI" }),
        {
          ...Samples.upscale,
          "2": node("ImageScaleBy", { image: ["2", 0], upscale_method: "cubic", scale_by: 9 })
        }
      ]
      const reports = yield* ComfyPreflight.checkAll(workflows)
      const offline = yield* Effect.forEach(workflows, (workflow) =>
        Effect.map(decodeNodes(workflow), (nodes) => Graph.validate(nodes, Nodes))
      )
      assert.deepStrictEqual(
        Array.map(reports, (report) => report.problems),
        offline
      )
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

  it.effect("gives a report for each workflow, in order, as check gives it", () =>
    Effect.gen(function* () {
      const workflows = [withImage("bird.png"), Samples.txt2img, withCheckpoint("sd_xl_base.safetensors")]
      const reports = yield* ComfyPreflight.checkAll(workflows)
      assert.deepStrictEqual(
        Array.map(reports, (report) => tagsOf(report)),
        [["MissingInputFile"], [], ["MissingModel"]]
      )
      assert.deepStrictEqual(reports, yield* Effect.forEach(workflows, (workflow) => checked(workflow)))
      assert.deepStrictEqual(yield* ComfyPreflight.checkAll([]), [])
    })
  )

  it.effect("fails with the report of a workflow that has a problem, and passes one that has none", () =>
    Effect.gen(function* () {
      yield* ComfyPreflight.checkOrFail(Samples.txt2img)
      const error = yield* Effect.flip(ComfyPreflight.checkOrFail(withImage("bird.png")))
      assert.instanceOf(error, ComfyPreflight.PreflightFailed)
      assert.deepStrictEqual(error.reports, [yield* checked(withImage("bird.png"))])
      assert.strictEqual(
        error.message,
        `Node 1 (LoadImage)'s image is "bird.png", which is not in the server's input folder. Upload the file (UploadImage) before queueing the workflow.`
      )
    })
  )

  it.effect("fails with every report when one of several workflows has a problem, and says which", () =>
    Effect.gen(function* () {
      yield* ComfyPreflight.checkAllOrFail([Samples.txt2img, Samples.upscale])
      yield* ComfyPreflight.checkAllOrFail([])
      const error = yield* Effect.flip(ComfyPreflight.checkAllOrFail([Samples.txt2img, withImage("bird.png")]))
      assert.instanceOf(error, ComfyPreflight.PreflightFailed)
      assert.deepStrictEqual(
        Array.map(error.reports, (report) => tagsOf(report)),
        [[], ["MissingInputFile"]]
      )
      assert.strictEqual(
        error.message,
        `Workflow 2: Node 1 (LoadImage)'s image is "bird.png", which is not in the server's input folder. Upload the file (UploadImage) before queueing the workflow.`
      )
    })
  )

  // Both took a list before 0.0.5.
  it.effect("does not compile with a list where one workflow goes, nor pass it when nothing checks types", () =>
    Effect.gen(function* () {
      // @ts-expect-error several workflows go to `checkAll`
      const report = yield* ComfyPreflight.check([Samples.txt2img, Samples.upscale])
      assert.deepStrictEqual(tagsOf(report), ["MalformedNode", "MalformedNode"])
      // @ts-expect-error several workflows go to `checkAllOrFail`
      const error = yield* Effect.flip(ComfyPreflight.checkOrFail([Samples.txt2img]))
      assert.instanceOf(error, ComfyPreflight.PreflightFailed)
      // @ts-expect-error one workflow goes to `checkOrFail`
      const exit = yield* Effect.exit(ComfyPreflight.checkAllOrFail(withImage("bird.png")))
      assert.isTrue(Exit.isFailure(exit))
    })
  )
})

const checkpoints = ["sd_xl_base_1.0.safetensors", "v1-5-pruned-emaonly.safetensors"]

layer(FakeComfy.layerClientWith({ models: { checkpoints, unet: checkpoints, loras: [] } }))(
  "ComfyPreflight with two model folders that hold the same files",
  (twoFolders) => {
    twoFolders.effect("names no folder for a model file the server lacks", () =>
      Effect.gen(function* () {
        const report = yield* checked(withCheckpoint("sd_xl_base.safetensors"))
        assert.deepStrictEqual(report.problems, [
          Problem.cases.MissingModel.make({
            nodeId: "4",
            classType: "CheckpointLoaderSimple",
            input: "ckpt_name",
            file: "sd_xl_base.safetensors",
            choices: Template.Choices.cases.Closest.make({ choices: ["sd_xl_base_1.0.safetensors"] })
          })
        ])
        assert.strictEqual(
          ComfyPreflight.describeProblem(report.problems[0]!),
          `Node 4 (CheckpointLoaderSimple)'s ckpt_name is "sd_xl_base.safetensors", a model file the server does not have. Did you mean "sd_xl_base_1.0.safetensors"?`
        )
      })
    )
  }
)

// -----------------------------------------------------------------------------
// Through a pool, and with a folder that cannot be listed
// -----------------------------------------------------------------------------

const PlatformLayer = Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

const backendWith = (options: FakeComfy.Options) =>
  Effect.map(Layer.build(FakeComfy.layerWith(options).pipe(Layer.provide(nodeHttpServer))), (context) =>
    Context.get(context, ComfyConnection.ComfyConnection)
  )

layer(PlatformLayer, { buildPerTest: true })("ComfyPreflight with a model folder that cannot be listed", (it) => {
  it.effect("still reports a missing model file, without its folder", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* backendWith({})
      const failing = HttpClient.transform(yield* HttpClient.HttpClient, (own, request) =>
        String.endsWith(new URL(request.url).pathname, "/api/models/loras")
          ? Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 500 })))
          : own
      )
      const context = yield* Layer.build(
        ComfyClient.layer({ baseUrl }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, failing)))
      )
      const report = yield* Effect.provideContext(checked(withCheckpoint("sd_xl_base.safetensors")), context)
      assert.deepStrictEqual(report.problems, [
        Problem.cases.MissingModel.make({
          nodeId: "4",
          classType: "CheckpointLoaderSimple",
          input: "ckpt_name",
          file: "sd_xl_base.safetensors",
          choices: Template.Choices.cases.Closest.make({ choices: ["sd_xl_base_1.0.safetensors"] })
        })
      ])
    })
  )
})

layer(PlatformLayer, { buildPerTest: true })("ComfyPreflight with several workflows", (it) => {
  it.effect("asks the server for each class, its list of classes and its model folders once", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* backendWith({ models: { checkpoints } })
      const asked = yield* Ref.make<ReadonlyArray<string>>([])
      const recording = HttpClient.transform(yield* HttpClient.HttpClient, (own, request) =>
        Effect.andThen(
          Ref.update(asked, (paths) => [...paths, new URL(request.url).pathname]),
          own
        )
      )
      const context = yield* Layer.build(
        ComfyClient.layer({ baseUrl }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, recording)))
      )
      const askedOnce = Effect.fnUntraced(function* () {
        assert.deepStrictEqual(Array.sort(yield* Ref.getAndSet(asked, []), String.Order), [
          "/api/models",
          "/api/models/checkpoints",
          "/api/object_info",
          "/api/object_info/CheckpointLoaderSimple",
          "/api/object_info/KSamplr"
        ])
      })
      const workflows = [lacking(1), lacking(2)]
      const reports = yield* Effect.provideContext(ComfyPreflight.checkAll(workflows), context)
      assert.deepStrictEqual(
        Array.map(reports, (report) => tagsOf(report)),
        [
          ["UnknownNodeClass", "MissingModel"],
          ["UnknownNodeClass", "MissingModel"]
        ]
      )
      yield* askedOnce()
      const error = yield* Effect.flip(Effect.provideContext(ComfyPreflight.checkAllOrFail(workflows), context))
      assert.instanceOf(error, ComfyPreflight.PreflightFailed)
      assert.deepStrictEqual(error.reports, reports)
      yield* askedOnce()
    })
  )
})

layer(PlatformLayer, { buildPerTest: true })("ComfyPreflight through a pool", (pool) => {
  pool.effect("takes a class one backend has, and checks against one backend when the call names it", () =>
    Effect.gen(function* () {
      const withoutLoadImage = yield* backendWith({ objectInfo: Record.remove(Samples.objectInfo, "LoadImage") })
      const full = yield* backendWith({})
      const context = yield* Layer.build(
        ComfyPool.layerComfyClient().pipe(
          Layer.provide(
            ComfyBackends.layer(
              {
                "gpu-0": { connection: { baseUrl: withoutLoadImage.baseUrl } },
                "gpu-1": { connection: { baseUrl: full.baseUrl } }
              },
              { healthCheckInterval: false }
            )
          )
        )
      )
      const pooled = <A, E>(effect: Effect.Effect<A, E, ComfyClient.ComfyClient>) =>
        Effect.provideService(effect, ComfyClient.ComfyClient, Context.get(context, ComfyClient.ComfyClient))
      assert.deepStrictEqual(yield* pooled(checked(Samples.upscale)), { problems: [] })
      assert.deepStrictEqual(tagsOf(yield* pooled(checked(Samples.upscale).pipe(PoolRouting.withBackend("gpu-0")))), [
        "UnknownNodeClass"
      ])
      assert.deepStrictEqual(yield* pooled(checked(Samples.upscale).pipe(PoolRouting.withBackend("gpu-1"))), {
        problems: []
      })
    })
  )
})

// -----------------------------------------------------------------------------
// Against recorded ComfyUIs
// -----------------------------------------------------------------------------

const Rejected = Schema.Struct({ prompt: Schema.Record(Schema.String, Schema.Unknown) })

const decodeObjectInfo = Schema.decodeUnknownEffect(Schema.Record(Schema.String, Schema.Unknown))

const decodePrompt = Schema.decodeUnknownEffect(Rejected.fields.prompt)

// A recording, and the fake ComfyUI with the recorded ComfyUI's node classes.
const recordedLayer = (version: string) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const recording = yield* Recording.Recording
      const objectInfo = yield* decodeObjectInfo(yield* recording.objectInfo)
      return FakeComfy.layerClientWith({ objectInfo })
    })
  ).pipe(Layer.provideMerge(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer))))

for (const version of Recording.recorded) {
  layer(recordedLayer(version))(`ComfyPreflight against ComfyUI ${version}'s classes`, (recorded) => {
    recorded.effect("finds nothing wrong with the prompts ComfyUI ran, and what it refused in those it refused", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        const ran = yield* Effect.forEach(recording.manifest.scenarios, (scenario) =>
          Effect.map(recording.transcript(scenario), (transcript) => Record.values(transcript.prompts))
        )
        const prompts = yield* Effect.forEach(Array.flatten(ran), (prompt) => decodePrompt(prompt))
        assert.isTrue(Array.isReadonlyArrayNonEmpty(prompts))
        const reports = yield* ComfyPreflight.checkAll(prompts)
        assert.deepStrictEqual(
          Array.flatMap(reports, (report) => report.problems),
          []
        )
        const refused = Array.filter(recording.http, (exchange) => String.startsWith(exchange.name, "reject "))
        const rejected = yield* Effect.forEach(refused, (exchange) =>
          Schema.decodeUnknownEffect(Rejected)(
            exchange.request.body !== undefined && Recording.Body.guards.Json(exchange.request.body)
              ? exchange.request.body.value
              : undefined
          )
        )
        const found = yield* ComfyPreflight.checkAll(Array.map(rejected, ({ prompt }) => prompt))
        assert.deepStrictEqual(
          Record.fromEntries(Array.zipWith(refused, found, (exchange, report) => [exchange.name, tagsOf(report)])),
          {
            "reject an unknown node class": ["UnknownNodeClass"],
            "reject no output node": ["NoOutputNode"],
            "reject values out of range or not among the choices": ["BelowMin", "UnknownChoice", "UnknownOption"],
            "reject a required input missing": ["MissingInput"],
            "reject a link to a node that is not there": ["MissingSource"]
          }
        )
      })
    )
  })
}
