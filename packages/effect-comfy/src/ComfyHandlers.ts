/**
 * Implements `ComfyRpcs` against a ComfyUI server: REST for the one-shot
 * procedures, the WebSocket for `Run`, `WatchPrompt`, `QueueStatus` and
 * `Events`.
 *
 * The layer needs a `ComfyConnection`. Provide it to `RpcServer` to host the
 * operations; `ComfyClient.layerFromConnection` uses it to call them
 * in-process. When a `Reactivity` service is present in the environment, write
 * handlers invalidate the matching `ComfyRpcs.ReactivityKeys`.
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
import { Effect, Layer, Option, Schema, Stream } from "effect"
import { Reactivity } from "effect/reactivity"
import type { Rpc, RpcGroup } from "effect/rpc"
import { ComfyConnection } from "./ComfyConnection.ts"
import { ServerEvent } from "./ComfyEvents.ts"
import { ComfyRpcs, ReactivityKeys } from "./ComfyRpcs.ts"
import { RunEvent, SystemStats } from "./ComfySchema.ts"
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
    const connection = yield* ComfyConnection
    const { getJson, postJson } = yield* ComfyHttp.ComfyHttp
    const prompts = yield* Prompts.Prompts
    const files = yield* Files.Files
    const templates = yield* Templates.Templates
    const reactivity = yield* Effect.serviceOption(Reactivity.Reactivity)

    const invalidate = (keys: ReadonlyArray<string>): Effect.Effect<void> =>
      Option.match(reactivity, {
        onNone: () => Effect.void,
        onSome: (service) => service.invalidate(keys)
      })

    const mutates =
      (keys: ReadonlyArray<string>) =>
      <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
        Option.match(reactivity, {
          onNone: () => effect,
          onSome: (service) => service.mutation(keys, effect)
        })

    const notifyRun = <E, R>(stream: Stream.Stream<RunEvent, E, R>): Stream.Stream<RunEvent, E, R> =>
      Option.isNone(reactivity)
        ? stream
        : stream.pipe(
            Stream.tap((event) => (RunEvent.guards.Queued(event) ? invalidate([ReactivityKeys.queue]) : Effect.void)),
            Stream.ensuring(invalidate([ReactivityKeys.queue, ReactivityKeys.history]))
          )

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
      QueuePrompt: (queueing) => prompts.queuePrompt(queueing).pipe(mutates([ReactivityKeys.queue])),
      GetQueue: () => prompts.queue,
      CancelQueued: ({ promptIds }) => postJson("/queue", { delete: promptIds }).pipe(mutates([ReactivityKeys.queue])),
      ClearQueue: () => postJson("/queue", { clear: true }).pipe(mutates([ReactivityKeys.queue])),
      Interrupt: ({ promptId }) =>
        postJson("/interrupt", { prompt_id: promptId }).pipe(mutates([ReactivityKeys.queue, ReactivityKeys.history])),
      FreeMemory: ({ unloadModels, freeMemory }) =>
        postJson("/free", { unload_models: unloadModels ?? true, free_memory: freeMemory ?? true }).pipe(
          mutates([ReactivityKeys.systemStats])
        ),
      GetHistory: prompts.history,
      DeleteHistory: ({ promptIds }) =>
        postJson("/history", { delete: promptIds }).pipe(mutates([ReactivityKeys.history])),
      ClearHistory: () => postJson("/history", { clear: true }).pipe(mutates([ReactivityKeys.history])),
      GetImage: files.image,
      UploadImage: (uploading) => files.upload(uploading).pipe(mutates([ReactivityKeys.objectInfo])),
      Run: ({ workflow, ...queueing }) => notifyRun(prompts.run({ ...queueing, workflow: Effect.succeed(workflow) })),
      WatchPrompt: prompts.watch,
      QueueStatus: () => prompts.queueStatus,
      Events: ({ previews }) =>
        Stream.unwrap(
          Effect.map(connection.events, (subscription) => {
            const events = Stream.fromSubscription(subscription)
            return previews === true ? events : Stream.filter(events, (event) => !ServerEvent.guards.Preview(event))
          })
        ),
      DescribeTemplate: ({ settings, source, uploading }) =>
        Effect.map(templates.load(source, settings, { uploading }), (template) => Template.describe(template)),
      RunTemplate: (input) => notifyRun(templates.run(input)),
      ListWorkflows: () => files.listWorkflows,
      GetWorkflow: ({ path }) => files.readWorkflow(path, EditorWorkflow.EditorWorkflow),
      SaveWorkflow: (saving) => files.saveWorkflow(saving).pipe(mutates([ReactivityKeys.workflows])),
      MoveWorkflow: (moving) => files.moveWorkflow(moving).pipe(mutates([ReactivityKeys.workflows])),
      DeleteWorkflow: ({ path }) => files.deleteWorkflow(path).pipe(mutates([ReactivityKeys.workflows])),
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
