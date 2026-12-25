/** ComfyUI says it will remove its addresses without `/api`, so the client asks none that has a copy there. */
import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Layer, Order, Ref, Stream, String } from "effect"
import { HttpClient } from "effect/http"
import { ComfyClient, ComfyConnection, ComfySchema } from "../src/index.ts"
import { FakeComfy, Samples } from "../src/testing/index.ts"
import { nodeHttpServer } from "./FakeComfyNode.ts"

layer(FakeComfy.layer.pipe(Layer.provide(nodeHttpServer)))("the addresses the client asks", (it) => {
  it.effect("are under /api, but for those ComfyUI has once", () =>
    Effect.gen(function* () {
      const connection = yield* ComfyConnection.ComfyConnection
      const asked = yield* Ref.make<ReadonlyArray<string>>([])
      const http = HttpClient.tapRequest(connection.http, (request) =>
        Ref.update(asked, (all) => [...all, new URL(request.url).pathname])
      )
      const context = yield* Layer.build(
        ComfyClient.layerFromConnection.pipe(
          Layer.provide(Layer.succeed(ComfyConnection.ComfyConnection, { ...connection, http }))
        )
      )
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      const workflow = Samples.txt2img
      const photo = { image: FakeComfy.imageBytes, filename: "photo.png" }
      const promptId = yield* ComfySchema.randomPromptId
      const path = ComfySchema.WorkflowPath.make("fox.json")
      const originalRef = yield* comfy("UploadImage", photo)
      const outputs = yield* ComfySchema.outputsOf(comfy("Run", { workflow, promptId }))
      yield* Effect.forEach(ComfySchema.imagesOf(outputs), (image) => comfy("GetImage", image))
      yield* Effect.all([
        comfy("UploadMask", { ...photo, originalRef }),
        comfy("QueuePrompt", { workflow }),
        comfy("GetSystemStats"),
        comfy("GetFeatures"),
        comfy("GetObjectInfo", {}),
        comfy("GetObjectInfo", { nodeClass: "KSampler" }),
        comfy("GetNodeReplacements"),
        comfy("ListModelFolders"),
        comfy("ListModels", { folder: "checkpoints" }),
        Effect.option(comfy("GetModelMetadata", { folder: "checkpoints", filename: "none.safetensors" })),
        comfy("ListEmbeddings"),
        comfy("GetQueue"),
        comfy("GetHistory", {}),
        comfy("GetHistory", { promptId }),
        comfy("ListJobs", {}),
        comfy("GetJob", { promptId }),
        comfy("SaveWorkflow", { path, workflow: { nodes: [], links: [] } }),
        comfy("ListWorkflows"),
        comfy("GetWorkflow", { path }),
        comfy("DeleteWorkflow", { path }),
        comfy("ListTemplates"),
        comfy("CancelQueued", { promptIds: [promptId] }),
        comfy("Interrupt", { promptId }),
        comfy("FreeMemory", {}),
        comfy("DeleteHistory", { promptIds: [promptId] }),
        comfy("ClearHistory"),
        comfy("ClearQueue"),
        Stream.runDrain(Stream.take(comfy("SubscribeLogs", { backlog: true }), 1))
      ])
      const elsewhere = Array.filter(yield* Ref.get(asked), (address) => !String.startsWith(address, "/api/"))
      assert.deepStrictEqual(Array.sort(Array.dedupe(elsewhere), Order.String), [
        "/internal/logs/raw",
        "/internal/logs/subscribe",
        "/templates/index.json"
      ])
    }).pipe(Effect.scoped)
  )
})
