/**
 * Implements `ComfyRpcs` against a ComfyUI server: REST for the one-shot
 * procedures, the WebSocket for `Run`, `WatchPrompt` and `QueueStatus`.
 *
 * The layer needs a `ComfyConnection`. Provide it to `RpcServer` to host the
 * operations; `ComfyClient.layerFromConnection` uses it to call them
 * in-process.
 *
 * Queueing is safe to retry: a workflow sent with a prompt id (the caller's,
 * or a fresh UUID) is queued once, even when the answer to `POST /prompt` is
 * lost, and a `Run` with the id of a prompt ComfyUI already has follows that
 * prompt (one that was interrupted is queued again). `Run`, `RunTemplate` and
 * `WatchPrompt` end when ComfyUI's history says the prompt finished, also
 * when its events were missed or the socket stays down, and fail with
 * `PromptNotFound` when it left the queue without finishing. They fail with
 * a `ComfyRequestError` once ComfyUI has not answered for the connection's
 * `unreachableAfter`; a `Run` then leaves its prompt on the server when the
 * caller can find it again, as it does when served by a `ComfyHost` whose
 * caller's connection drops. A `Run` cancels only a prompt it queued.
 *
 * @since 0.0.0
 */
import { Effect, Layer, Schema } from "effect"
import type { Rpc, RpcGroup } from "effect/rpc"
import type { ComfyConnection } from "./ComfyConnection.ts"
import { ComfyRpcs } from "./ComfyRpcs.ts"
import { SystemStats } from "./ComfySchema.ts"
import { ObjectInfo } from "./workflow/NodeSpec.ts"
import * as EditorWorkflow from "./workflow/EditorWorkflow.ts"
import * as Files from "./internal/files.ts"
import * as ComfyHttp from "./internal/http.ts"
import * as Prompts from "./internal/prompts.ts"
import * as Templates from "./internal/templates.ts"
import * as Template from "./workflow/Template.ts"

const Names = Schema.Array(Schema.String)

const handlers = ComfyRpcs.toLayer(
  Effect.gen(function* () {
    const { getJson, postJson } = yield* ComfyHttp.ComfyHttp
    const prompts = yield* Prompts.Prompts
    const files = yield* Files.Files
    const templates = yield* Templates.Templates

    return ComfyRpcs.of({
      GetSystemStats: () => getJson("/system_stats", SystemStats),
      GetObjectInfo: ({ nodeClass }) =>
        getJson(nodeClass === undefined ? "/object_info" : `/object_info/${ComfyHttp.pathPart(nodeClass)}`, ObjectInfo),
      ListModelFolders: () => getJson("/models", Names),
      ListModels: ({ folder }) =>
        getJson(`/models/${ComfyHttp.pathPart(folder)}`, Names).pipe(
          Effect.catchTag("ComfyRequestError", (error) =>
            ComfyHttp.errorByStatus(error, {
              404: () => ComfyHttp.errorStatus(404, `ComfyUI has no model folder named "${folder}"`, error.body)
            })
          )
        ),
      ListEmbeddings: () => getJson("/embeddings", Names),
      QueuePrompt: prompts.queuePrompt,
      GetQueue: () => prompts.queue,
      CancelQueued: ({ promptIds }) => postJson("/queue", { delete: promptIds }),
      ClearQueue: () => postJson("/queue", { clear: true }),
      Interrupt: ({ promptId }) => postJson("/interrupt", { prompt_id: promptId }),
      FreeMemory: ({ unloadModels, freeMemory }) =>
        postJson("/free", { unload_models: unloadModels ?? true, free_memory: freeMemory ?? true }),
      GetHistory: prompts.history,
      DeleteHistory: ({ promptIds }) => postJson("/history", { delete: promptIds }),
      ClearHistory: () => postJson("/history", { clear: true }),
      GetImage: files.image,
      UploadImage: files.upload,
      Run: ({ workflow, ...queueing }) => prompts.run({ ...queueing, workflow: Effect.succeed(workflow) }),
      WatchPrompt: prompts.watch,
      QueueStatus: () => prompts.queueStatus,
      DescribeTemplate: ({ settings, source, uploading }) =>
        Effect.map(templates.load(source, settings, { uploading }), (template) => Template.describe(template)),
      RunTemplate: templates.run,
      ListWorkflows: () => files.listWorkflows,
      GetWorkflow: ({ path }) => files.readWorkflow(path, EditorWorkflow.EditorWorkflow),
      SaveWorkflow: files.saveWorkflow,
      MoveWorkflow: files.moveWorkflow,
      DeleteWorkflow: ({ path }) => files.deleteWorkflow(path),
      ListTemplates: () => files.listGallery
    })
  })
)

// The services the handlers are written with, all over one connection.
const services = Templates.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(Prompts.layer, Files.layer)),
  Layer.provideMerge(ComfyHttp.layer)
)

/**
 * @since 0.0.0
 * @category layers
 */
export const layer: Layer.Layer<Rpc.ToHandler<RpcGroup.Rpcs<typeof ComfyRpcs>>, never, ComfyConnection> = handlers.pipe(
  Layer.provide(services)
)
