import { assert, layer } from "@effect/vitest"
import {
  Array,
  Context,
  DateTime,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Order,
  PubSub,
  Queue,
  Record,
  Ref,
  Schema,
  Stream
} from "effect"
import { HttpClientRequest } from "effect/http"
import { RpcTest } from "effect/rpc"
import { TestClock } from "effect/testing"
import {
  ComfyClient,
  ComfyConnection,
  ComfyEvents,
  ComfyHandlers,
  ComfyRpcs,
  Graph,
  RpcGuards,
  Template
} from "../src/index.ts"
import * as FakeComfy from "./FakeComfy.ts"
import { txt2imgEditor } from "./fixtures/editor.ts"
import * as Nodes from "./fixtures/nodes.ts"
import { txt2img, upscale } from "./fixtures/workflows.ts"

// Test fixtures only.
// oxlint-disable-next-line effecttsgo/global-json -- the values are literals in this file
const toJson = (value: unknown): string => JSON.stringify(value)

// Narrows to the expected error, or fails the test.
const expectError = <S extends Schema.Top>(schema: S, value: unknown): S["Type"] =>
  Schema.is(schema)(value) ? value : assert.fail(`unexpected error: ${toJson(value)}`)

const Env = ComfyHandlers.layer.pipe(Layer.provideMerge(FakeComfy.layer))

const client = RpcTest.makeClient(ComfyRpcs.ComfyRpcs, { flatten: true })

const workflow = (classType: string) => ({
  "3": { class_type: classType, inputs: { seed: 1 } },
  "9": { class_type: "SaveImage", inputs: { images: ["3", 0] } }
})

const tags = (events: ReadonlyArray<ComfyRpcs.RunEvent>) =>
  Array.map(events, (event) =>
    ComfyRpcs.RunEvent.match(event, {
      Queued: () => "Queued",
      Started: () => "Started",
      Cached: () => "Cached",
      Executing: (e) => `Executing ${e.node}`,
      Progress: (e) => `Progress ${e.value}/${e.max}`,
      Preview: (e) => `Preview ${e.node}`,
      Executed: (e) => `Executed ${e.node}`,
      Succeeded: () => "Succeeded"
    })
  )

const posted = (path: string) =>
  Effect.gen(function* () {
    const { posts } = yield* FakeComfy.Fake
    return Array.map(
      Array.filter(yield* Ref.get(posts), (post) => post.path === path),
      (post) => post.body
    )
  })

layer(Env, { buildPerTest: true })("ComfyConnection", (it) => {
  it.effect("asks for previews with metadata, then reports the connection and the queue", () =>
    Effect.gen(function* () {
      const connection = yield* ComfyConnection.ComfyConnection
      const events = yield* connection.events
      const connected = yield* PubSub.take(events)
      const status = yield* PubSub.take(events)
      assert.deepStrictEqual(connected, ComfyEvents.ServerEvent.cases.Connected.make({}))
      assert.deepStrictEqual(status, ComfyEvents.ServerEvent.cases.Status.make({ queueRemaining: 0 }))
      assert.strictEqual(yield* Queue.take((yield* FakeComfy.Fake).hellos), ComfyEvents.featureFlags)
    }).pipe(Effect.scoped)
  )

  it.effect("reconnects when the server closes the socket", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const connection = yield* ComfyConnection.ComfyConnection
      const events = yield* connection.events
      yield* PubSub.take(events)
      yield* PubSub.take(events)
      yield* fake.dropSockets
      const again = yield* PubSub.take(events)
      assert.deepStrictEqual(again, ComfyEvents.ServerEvent.cases.Connected.make({}))
      // The new socket asks for preview metadata again.
      assert.strictEqual((yield* Queue.takeN(fake.hellos, 2)).length, 2)
    }).pipe(
      // The live clock, since the reconnect waits a real backoff.
      TestClock.withLive,
      Effect.scoped
    )
  )
})

describeDecode()

function describeDecode() {
  layer(Env, { buildPerTest: true })("decodeFrame", (it) => {
    it.effect("ignores unknown types, progress_state and frames it cannot read", () =>
      Effect.sync(() => {
        assert.isTrue(Option.isNone(ComfyEvents.decodeFrame('{"type":"progress_state","data":{"nodes":{}}}')))
        assert.isTrue(Option.isNone(ComfyEvents.decodeFrame('{"type":"crystools.monitor","data":{}}')))
        assert.isTrue(Option.isNone(ComfyEvents.decodeFrame("not json")))
        assert.isTrue(Option.isNone(ComfyEvents.decodeFrame('{"type":"progress","data":{"value":"half"}}')))
        assert.isTrue(Option.isNone(ComfyEvents.decodeFrame(new Uint8Array([0, 0, 0, 3, 0, 0]))))
      })
    )

    it.effect("marks an ExecutionBlocked error as blocked", () =>
      Effect.sync(() => {
        const event = ComfyEvents.decodeFrame(
          toJson({
            type: "execution_error",
            data: {
              prompt_id: "p",
              node_id: "5",
              node_type: "Blocker",
              executed: [],
              exception_message: "blocked",
              exception_type: "ExecutionBlocked",
              traceback: [],
              current_inputs: [],
              current_outputs: []
            }
          })
        )
        assert.isTrue(Option.isSome(event) && ComfyEvents.ServerEvent.guards.ExecutionError(event.value))
        if (Option.isSome(event) && ComfyEvents.ServerEvent.guards.ExecutionError(event.value)) {
          assert.isTrue(event.value.blocked)
        }
      })
    )
  })
}

layer(Env, { buildPerTest: true })("REST procedures", (it) => {
  it.effect("reads the server's stats, nodes, models and embeddings", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const stats = yield* comfy("GetSystemStats", undefined)
      assert.strictEqual(stats.system.comfyui_version, "0.3.40")
      assert.strictEqual(stats.devices[0]?.index, 0)
      const nodes = yield* comfy("GetObjectInfo", {})
      assert.strictEqual(nodes.KSampler?.category, "sampling")
      assert.deepStrictEqual(nodes.KSampler?.output, ["LATENT"])
      assert.deepStrictEqual(Record.keys(yield* comfy("GetObjectInfo", { nodeClass: "KSampler" })), ["KSampler"])
      assert.deepStrictEqual(yield* comfy("ListModelFolders", undefined), ["checkpoints", "loras", "vae"])
      assert.strictEqual((yield* comfy("ListModels", { folder: "checkpoints" })).length, 2)
      const missing = yield* comfy("ListModels", { folder: "nope" }).pipe(Effect.flip)
      assert.instanceOf(missing, ComfyRpcs.ComfyRequestError)
      assert.strictEqual(missing.message, 'ComfyUI has no model folder named "nope"')
      assert.strictEqual(missing.status, 404)
      assert.deepStrictEqual(yield* comfy("ListEmbeddings", undefined), ["easynegative"])
    }).pipe(Effect.scoped)
  )

  it.effect("sends ComfyUI's request bodies for the queue, history and memory", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      yield* comfy("CancelQueued", { promptIds: ["a", "b"] })
      yield* comfy("ClearQueue", undefined)
      yield* comfy("Interrupt", { promptId: "a" })
      yield* comfy("Interrupt", {})
      yield* comfy("FreeMemory", {})
      yield* comfy("FreeMemory", { unloadModels: false })
      yield* comfy("DeleteHistory", { promptIds: ["c"] })
      yield* comfy("ClearHistory", undefined)
      assert.deepStrictEqual(yield* posted("/queue"), [{ delete: ["a", "b"] }, { clear: true }])
      assert.deepStrictEqual(yield* posted("/interrupt"), [{ prompt_id: "a" }, {}])
      assert.deepStrictEqual(yield* posted("/free"), [
        { unload_models: true, free_memory: true },
        { unload_models: false, free_memory: true }
      ])
      assert.deepStrictEqual(yield* posted("/history"), [{ delete: ["c"] }, { clear: true }])
    }).pipe(Effect.scoped)
  )

  it.effect("downloads and uploads images", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const bytes = yield* comfy("GetImage", { filename: "ComfyUI_00001_.png", subfolder: "", type: "output" })
      assert.deepStrictEqual(bytes, FakeComfy.imageBytes)
      const missing = yield* comfy("GetImage", { filename: "nope.png", subfolder: "", type: "output" }).pipe(
        Effect.flip
      )
      assert.instanceOf(missing, ComfyRpcs.ComfyRequestError)
      assert.strictEqual(missing.status, 404)
      const uploaded = yield* comfy("UploadImage", {
        image: new Uint8Array([1, 2, 3]),
        filename: "cat.png",
        subfolder: "pets"
      })
      assert.deepStrictEqual(uploaded, { filename: "cat.png", subfolder: "pets", type: "input" })
      const body = yield* Ref.get((yield* FakeComfy.Fake).upload)
      assert.include(body, 'name="image"; filename="cat.png"')
      assert.notInclude(body, 'name="overwrite"')
    }).pipe(Effect.scoped)
  )

  it.effect("lists the queue in run order, though ComfyUI sends a heap", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const first = yield* comfy("QueuePrompt", { workflow: workflow("Waits") })
      const second = yield* comfy("QueuePrompt", { workflow: workflow("Waits") })
      const queue = yield* comfy("GetQueue", undefined)
      assert.deepStrictEqual(queue, { running: [], pending: [first, second] })
    }).pipe(Effect.scoped)
  )

  it.effect("rejects an invalid workflow with ComfyUI's error type and node errors", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const error = yield* comfy("QueuePrompt", { workflow: workflow("BadNode") }).pipe(Effect.flip)
      const failed = expectError(ComfyRpcs.PromptValidationError, error)
      assert.strictEqual(failed.errorType, "prompt_outputs_failed_validation")
      assert.deepStrictEqual(Record.keys(failed.nodeErrors), ["9"])
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("Run", (it) => {
  it.effect("follows a prompt to its outputs", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const events = yield* Stream.runCollect(comfy("Run", { workflow: workflow("KSampler") }))
      assert.deepStrictEqual(tags(events), [
        "Queued",
        "Started",
        "Cached",
        "Executing 3",
        "Progress 1/2",
        "Progress 2/2",
        "Executing 9",
        "Executed 9",
        "Succeeded"
      ])
      const promptId = events[0]?.promptId ?? ""
      assert.deepStrictEqual(
        events.at(-1),
        ComfyRpcs.RunEvent.cases.Succeeded.make({ promptId, outputs: { "9": { images: [FakeComfy.outputImage] } } })
      )
      const history = yield* comfy("GetHistory", { promptId })
      assert.strictEqual(history[0]?.status, "success")
    }).pipe(Effect.scoped)
  )

  it.effect("sends live previews when asked", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const events = yield* Stream.runCollect(comfy("Run", { workflow: workflow("KSampler"), previews: true }))
      const previews = Array.filter(events, ComfyRpcs.RunEvent.guards.Preview)
      assert.strictEqual(previews.length, 1)
      assert.strictEqual(previews[0]?.format, "jpeg")
      assert.deepStrictEqual(previews[0]?.image, FakeComfy.previewBytes)
    }).pipe(Effect.scoped)
  )

  it.effect("fails with the node's error when a node raises", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const error = yield* Stream.runCollect(comfy("Run", { workflow: workflow("Fails") })).pipe(Effect.flip)
      const failed = expectError(ComfyRpcs.RunFailed, error)
      assert.strictEqual(failed.nodeId, "3")
      assert.strictEqual(failed.nodeType, "KSampler")
      assert.strictEqual(failed.exceptionType, "torch.OutOfMemoryError")
      assert.strictEqual(failed.message, "CUDA out of memory")
      const [entry] = yield* comfy("GetHistory", { promptId: failed.promptId })
      assert.strictEqual(entry?.status, "error")
      assert.strictEqual(entry?.error?.message, "CUDA out of memory")
    }).pipe(Effect.scoped)
  )

  it.effect("fails with RunInterrupted when the prompt is interrupted", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const error = yield* Stream.runCollect(comfy("Run", { workflow: workflow("Interrupted") })).pipe(Effect.flip)
      const failed = expectError(ComfyRpcs.RunInterrupted, error)
      assert.strictEqual(failed.nodeId, "3")
      const [entry] = yield* comfy("GetHistory", { promptId: failed.promptId })
      assert.strictEqual(entry?.status, "interrupted")
    }).pipe(Effect.scoped)
  )

  it.effect("fails with PromptValidationError before anything is queued", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const error = yield* Stream.runCollect(comfy("Run", { workflow: workflow("BadNode") })).pipe(Effect.flip)
      assert.instanceOf(error, ComfyRpcs.PromptValidationError)
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("WatchPrompt", (it) => {
  it.effect("follows a queued prompt until it finishes", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const { promptId } = yield* comfy("QueuePrompt", { workflow: workflow("Waits") })
      const events = yield* Queue.unbounded<ComfyRpcs.RunEvent>()
      const fiber = yield* comfy("WatchPrompt", { promptId }).pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped
      )
      const [queued] = yield* Queue.takeN(events, 1)
      assert.deepStrictEqual(queued, ComfyRpcs.RunEvent.cases.Queued.make({ promptId, number: 0 }))
      yield* fake.release
      yield* Fiber.join(fiber)
      const rest = yield* Queue.takeAll(events)
      assert.strictEqual(tags(rest).at(-1), "Succeeded")
    }).pipe(Effect.scoped)
  )

  it.effect("follows a prompt another client queued, which sends this one no events", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const connection = yield* ComfyConnection.ComfyConnection
      const promptId = "5a0c1f0e-6a4e-4c1b-9d43-2f7e0b8a9c11"
      yield* connection.http.execute(
        HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/prompt"), {
          prompt: workflow("Waits"),
          prompt_id: promptId,
          client_id: "someone-else"
        })
      )
      const events = yield* Queue.unbounded<ComfyRpcs.RunEvent>()
      const fiber = yield* comfy("WatchPrompt", { promptId }).pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped
      )
      yield* Queue.take(events)
      yield* fake.release
      yield* Fiber.join(fiber)
      // Only the queue changes reach this connection; the end comes from the history.
      assert.deepStrictEqual(tags(yield* Queue.takeAll(events)), ["Succeeded"])
    }).pipe(Effect.scoped)
  )

  it.effect("ends at once for a finished prompt, and fails for an unknown one", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const ran = yield* Stream.runCollect(comfy("Run", { workflow: workflow("KSampler") }))
      const promptId = ran[0]?.promptId ?? ""
      assert.deepStrictEqual(tags(yield* Stream.runCollect(comfy("WatchPrompt", { promptId }))), ["Succeeded"])
      const unknown = yield* Stream.runCollect(comfy("WatchPrompt", { promptId: "nope" })).pipe(Effect.flip)
      assert.instanceOf(unknown, ComfyRpcs.PromptNotFound)
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("QueueStatus", (it) => {
  it.effect("sends the queue now and again when it changes", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const queues = yield* Queue.unbounded<typeof ComfyRpcs.Queue.Type>()
      yield* comfy("QueueStatus", undefined).pipe(
        Stream.runForEach((queue) => Queue.offer(queues, queue)),
        Effect.forkScoped
      )
      const [now] = yield* Queue.takeN(queues, 1)
      assert.deepStrictEqual(now, { running: [], pending: [] })
      const queued = yield* comfy("QueuePrompt", { workflow: workflow("Waits") })
      const [next] = yield* Queue.takeN(queues, 1)
      assert.deepStrictEqual(next, { running: [], pending: [queued] })
    }).pipe(Effect.scoped)
  )
})

const remote = (token: typeof FakeComfy.token | undefined) =>
  Layer.build(Layer.unwrap(Effect.map(FakeComfy.hostUrl, (url) => ComfyClient.layerRemote({ url, token })))).pipe(
    Effect.map(Context.get(ComfyClient.ComfyClient))
  )

layer(FakeComfy.layer, { buildPerTest: true })("ComfyHost", (it) => {
  it.effect("serves the procedures and streams to a remote client with the token", () =>
    Effect.gen(function* () {
      const comfy = yield* remote(FakeComfy.token)
      const stats = yield* comfy("GetSystemStats", undefined)
      assert.strictEqual(stats.system.os, "posix")
      const events = yield* Stream.runCollect(comfy("Run", { workflow: workflow("KSampler"), previews: true }))
      const preview = Array.findFirst(events, ComfyRpcs.RunEvent.guards.Preview)
      assert.isTrue(Option.isSome(preview))
      if (Option.isSome(preview)) {
        assert.deepStrictEqual(preview.value.image, FakeComfy.previewBytes)
      }
      assert.strictEqual(tags(events).at(-1), "Succeeded")
    }).pipe(Effect.scoped)
  )

  it.effect("refuses calls without the token", () =>
    Effect.gen(function* () {
      const comfy = yield* remote(undefined)
      const exit = yield* Effect.exit(comfy("GetSystemStats", undefined))
      assert.isTrue(Exit.isFailure(exit))
      const error = yield* Effect.flip(comfy("GetSystemStats", undefined))
      assert.instanceOf(error, RpcGuards.Unauthorized)
    }).pipe(Effect.scoped)
  )

  it.effect("ComfyClient.layer calls ComfyUI directly", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const context = yield* Layer.build(ComfyClient.layer({ baseUrl }))
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      assert.deepStrictEqual(yield* comfy("ListEmbeddings", undefined), ["easynegative"])
    }).pipe(Effect.scoped)
  )
})

const PostedPrompt = Schema.Struct({
  prompt: Schema.Record(Schema.String, Template.ApiNode),
  partial_execution_targets: Schema.optional(Schema.Array(Schema.String))
})

// The body of the last prompt posted.
const lastPrompt = Effect.flatMap(posted("/prompt"), (bodies) =>
  Effect.orDie(Schema.decodeUnknownEffect(PostedPrompt)(bodies.at(-1)))
)

const inline = (source: ComfyRpcs.Workflow) => ComfyRpcs.TemplateSource.cases.Inline.make({ workflow: source })

const problemsOf = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.map(Effect.flip(effect), (error) => expectError(Template.TemplateInvalid, error).problems)

layer(Env, { buildPerTest: true })("DescribeTemplate", (it) => {
  it.effect("lists the parameters and outputs, fetching each class once until the socket reconnects", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const { classRequests } = yield* FakeComfy.Fake
      const description = yield* comfy("DescribeTemplate", { source: inline(txt2img) })
      assert.strictEqual(description.parameters.length, 13)
      assert.deepStrictEqual(description.outputs, [{ node: "9", classType: "SaveImage", title: "Save Image" }])
      yield* comfy("DescribeTemplate", { source: inline(txt2img) })
      assert.strictEqual((yield* Ref.get(classRequests)).length, 6)

      yield* (yield* ComfyConnection.ComfyConnection).events
      yield* comfy("DescribeTemplate", { source: inline(txt2img) })
      assert.strictEqual((yield* Ref.get(classRequests)).length, 12)
    }).pipe(Effect.scoped)
  )

  it.effect("reports classes the server does not have with the other problems", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const problems = yield* problemsOf(
        comfy("DescribeTemplate", {
          source: inline({ ...txt2img, "10": { class_type: "UpscaleModelLoader", inputs: {} } }),
          settings: { params: { prompt: { input: "Prompt.text" } } }
        })
      )
      assert.deepStrictEqual(problems, [
        { _tag: "UnknownNodeClass", node: "10", classType: "UpscaleModelLoader" },
        { _tag: "UnknownName", name: "Prompt.text" }
      ])
    }).pipe(Effect.scoped)
  )
  it.effect("checks a workflow built with Graph like any other, ranges and server files included", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const built = Graph.build((graph) => {
        const photo = graph.add(Nodes.LoadImage, { image: "bird.png" }, { title: "Photo" })
        const scaled = graph.add(Nodes.ImageScaleBy, { image: photo.IMAGE, scale_by: 100 })
        graph.add(Nodes.SaveImage, { images: scaled, filename_prefix: "big" })
      })
      const problems = yield* problemsOf(comfy("DescribeTemplate", { source: inline(built) }))
      assert.deepStrictEqual(Array.map(problems, Template.describeProblem), [
        '"1.image" (1.image): Expected "cat.png" | "dog.png"',
        '"2.scale_by" (2.scale_by): Expected a value less than or equal to 8'
      ])
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("RunTemplate", (it) => {
  it.effect("sets values by name, then runs the workflow as Run does", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const events = yield* Stream.runCollect(
        comfy("RunTemplate", {
          source: inline(txt2img),
          settings: { params: { prompt: { input: "Positive.text" } } },
          params: { prompt: "a dog", "KSampler.steps": 12 }
        })
      )
      assert.strictEqual(tags(events).at(-1), "Succeeded")
      const { partial_execution_targets, prompt } = yield* lastPrompt
      assert.strictEqual(prompt["6"]?.inputs["text"], "a dog")
      assert.strictEqual(prompt["3"]?.inputs["steps"], 12)
      assert.strictEqual(prompt["3"]?.inputs["seed"], 156680208700286)
      assert.isUndefined(partial_execution_targets)
    }).pipe(Effect.scoped)
  )

  it.effect("runs only the outputs asked for, by title or id", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      yield* Stream.runDrain(comfy("RunTemplate", { source: inline(upscale), outputs: ["Big", "4"] }))
      assert.deepStrictEqual((yield* lastPrompt).partial_execution_targets, ["3", "4"])
      const problems = yield* problemsOf(
        Stream.runDrain(comfy("RunTemplate", { source: inline(upscale), outputs: ["Upscale"] }))
      )
      assert.deepStrictEqual(problems, [{ _tag: "UnknownOutput", name: "Upscale" }])
    }).pipe(Effect.scoped)
  )

  it.effect("uploads files for inputs that take them, and sets the names the server gives", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const bytes = new Uint8Array([1, 2, 3])
      yield* Stream.runDrain(
        comfy("RunTemplate", {
          source: inline(upscale),
          uploads: { "Photo.image": { filename: "new.png", bytes } }
        })
      )
      assert.strictEqual((yield* lastPrompt).prompt["1"]?.inputs["image"], "new.png")
      assert.include(yield* Ref.get((yield* FakeComfy.Fake).upload), 'filename="new.png"')
    }).pipe(Effect.scoped)
  )

  it.effect("checks every value and file before uploading or queueing anything", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const problems = yield* problemsOf(
        Stream.runDrain(
          comfy("RunTemplate", {
            source: inline(upscale),
            params: { "Upscale.scale_by": 100 },
            uploads: {
              "Photo.image": { filename: "a.png", bytes: new Uint8Array([1]) },
              "Upscale.upscale_method": { filename: "b.png", bytes: new Uint8Array([2]) }
            }
          })
        )
      )
      assert.deepStrictEqual(Array.map(problems, Template.describeProblem), [
        '"Upscale.scale_by" (2.scale_by): Expected a value less than or equal to 8',
        '"Upscale.upscale_method" (2.upscale_method) does not take an uploaded file'
      ])
      assert.strictEqual(yield* Ref.get((yield* FakeComfy.Fake).upload), "")
      assert.deepStrictEqual(yield* posted("/prompt"), [])
    }).pipe(Effect.scoped)
  )
})

const saved = (path: string) => ComfyRpcs.TemplateSource.cases.Saved.make({ path })
const fromGallery = (name: string, module?: string) => ComfyRpcs.TemplateSource.cases.Gallery.make({ name, module })

layer(Env, { buildPerTest: true })("Saved workflows and the template gallery", (it) => {
  it.effect("lists the user's workflows, leaving out the editor's bookmarks and other files", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const entries = yield* comfy("ListWorkflows", undefined)
      assert.deepStrictEqual(
        Array.map(entries, (entry) => [
          entry.path,
          entry.size,
          Option.map(Option.fromUndefinedOr(entry.modified), DateTime.toEpochMillis)
        ]),
        [
          ["txt2img.json", 100, Option.some(1_764_000_000_250)],
          ["api/upscale.json", 100, Option.some(1_764_000_000_250)]
        ]
      )
    }).pipe(Effect.scoped)
  )

  it.effect("reads a saved workflow, and names the path it cannot find", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const editor = yield* comfy("GetWorkflow", { path: "txt2img.json" })
      assert.deepStrictEqual(editor.extra, { "effect-comfy": FakeComfy.savedSettings })
      const missing = yield* Effect.flip(comfy("GetWorkflow", { path: "missing.json" }))
      assert.deepStrictEqual(missing, new ComfyRpcs.WorkflowNotFound({ path: "missing.json" }))
    }).pipe(Effect.scoped)
  )

  it.effect("lists ComfyUI's templates and the custom nodes' templates", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      assert.deepStrictEqual(yield* comfy("ListTemplates", undefined), [
        {
          name: "default",
          group: "Basics",
          title: "Image Generation",
          description: "Make a picture",
          mediaType: "image"
        },
        { name: "scale-photo", module: "comfyui-scaler" }
      ])
    }).pipe(Effect.scoped)
  )

  it.effect("describes a saved workflow in the editor format with the settings it carries", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const description = yield* comfy("DescribeTemplate", { source: saved("txt2img.json") })
      assert.deepStrictEqual(description.settings, FakeComfy.savedSettings)
      const prompt = Array.findFirst(description.parameters, (parameter) => parameter.address === "6.text")
      assert.deepStrictEqual(
        Option.map(prompt, (parameter) => parameter.names),
        Option.some(["Positive.text", "prompt"])
      )
    }).pipe(Effect.scoped)
  )

  it.effect("runs saved, gallery and inline workflows in the editor format, converted", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      yield* Stream.runDrain(comfy("RunTemplate", { source: saved("txt2img.json"), params: { prompt: "a dog" } }))
      const fromSaved = (yield* lastPrompt).prompt
      assert.strictEqual(fromSaved["6"]?.inputs["text"], "a dog")
      assert.strictEqual(fromSaved["3"]?.inputs["seed"], 156680208700286)

      yield* Stream.runDrain(comfy("RunTemplate", { source: fromGallery("scale-photo", "comfyui-scaler") }))
      assert.deepStrictEqual(Array.sort(Record.keys((yield* lastPrompt).prompt), Order.String), ["1", "2:1", "3"])

      yield* Stream.runDrain(
        comfy("RunTemplate", { source: inline(txt2imgEditor), params: { "Positive.text": "a fox" } })
      )
      assert.strictEqual((yield* lastPrompt).prompt["6"]?.inputs["text"], "a fox")

      const unknown = yield* Effect.flip(Stream.runDrain(comfy("RunTemplate", { source: fromGallery("nope") })))
      assert.include(expectError(ComfyRpcs.ComfyRequestError, unknown).message, 'no workflow named "nope"')
    }).pipe(Effect.scoped)
  )

  it.effect("saves a workflow, refusing to replace one unless asked", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const { files } = yield* FakeComfy.Fake
      const original = yield* comfy("GetWorkflow", { path: "txt2img.json" })
      const entry = yield* comfy("SaveWorkflow", { path: "copies/fox.json", workflow: original })
      assert.strictEqual(entry.path, "copies/fox.json")
      assert.deepStrictEqual(Record.get(yield* Ref.get(files), "workflows/copies/fox.json"), Option.some(original))

      const taken = yield* Effect.flip(comfy("SaveWorkflow", { path: "copies/fox.json", workflow: { nodes: [] } }))
      assert.deepStrictEqual(taken, new ComfyRpcs.WorkflowExists({ path: "copies/fox.json" }))
      yield* comfy("SaveWorkflow", { path: "copies/fox.json", workflow: { nodes: [] }, overwrite: true })
      assert.deepStrictEqual(yield* comfy("GetWorkflow", { path: "copies/fox.json" }), { nodes: [] })
    }).pipe(Effect.scoped)
  )

  it.effect("moves and deletes saved workflows", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const moved = yield* comfy("MoveWorkflow", { from: "txt2img.json", to: "archive/txt2img.json" })
      assert.strictEqual(moved.path, "archive/txt2img.json")
      const paths = Array.map(yield* comfy("ListWorkflows", undefined), (entry) => entry.path)
      assert.deepStrictEqual(paths, ["api/upscale.json", "archive/txt2img.json"])

      const taken = yield* Effect.flip(comfy("MoveWorkflow", { from: "archive/txt2img.json", to: "api/upscale.json" }))
      assert.deepStrictEqual(taken, new ComfyRpcs.WorkflowExists({ path: "api/upscale.json" }))
      const gone = yield* Effect.flip(comfy("MoveWorkflow", { from: "txt2img.json", to: "b.json" }))
      assert.deepStrictEqual(gone, new ComfyRpcs.WorkflowNotFound({ path: "txt2img.json" }))

      yield* comfy("DeleteWorkflow", { path: "archive/txt2img.json" })
      const deleted = yield* Effect.flip(comfy("GetWorkflow", { path: "archive/txt2img.json" }))
      assert.deepStrictEqual(deleted, new ComfyRpcs.WorkflowNotFound({ path: "archive/txt2img.json" }))
      const again = yield* Effect.flip(comfy("DeleteWorkflow", { path: "archive/txt2img.json" }))
      assert.deepStrictEqual(again, new ComfyRpcs.WorkflowNotFound({ path: "archive/txt2img.json" }))
    }).pipe(Effect.scoped)
  )

  it("names only workflow files, keeping the editor's hidden files out of reach", () => {
    const isPath = Schema.is(ComfyRpcs.WorkflowPath)
    assert.isTrue(isPath("portraits/fox.json"))
    assert.isFalse(isPath("../secrets.json"))
    assert.isFalse(isPath(".index.json"))
    assert.isFalse(isPath(".hidden/fox.json"))
    assert.isFalse(isPath("notes.txt"))
  })

  it.effect("names the user on every request when one is set", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const context = yield* Layer.build(ComfyClient.layer({ baseUrl, user: "alice" }))
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      yield* comfy("ListWorkflows", undefined)
      yield* comfy("GetWorkflow", { path: "txt2img.json" })
      yield* (yield* client)("ListWorkflows", undefined)
      assert.deepStrictEqual(yield* Ref.get((yield* FakeComfy.Fake).users), ["alice", "alice", ""])
    }).pipe(Effect.scoped)
  )
})
