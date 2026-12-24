/**
 * Direct in-fiber implementations of every procedure in `ComfyRpcs`, shared by
 * `ComfyHandlers` (single server) and `effect-comfy/pool`'s `ComfyBackends`
 * (per-backend handles with no inner RPC hop so `Prompts.CallerGone` and fiber
 * context propagate directly).
 */
import { Effect, Option, Schema, Stream } from "effect"
import type { Reactivity } from "effect/reactivity"
import type { Rpc, RpcGroup } from "effect/rpc"
import type { ComfyConnection } from "../ComfyConnection.ts"
import { ServerEvent } from "../ComfyEvents.ts"
import { type ComfyRpcs, ReactivityKeys } from "../ComfyRpcs.ts"
import { type NodeReplacements, RunEvent, SystemStats } from "../ComfySchema.ts"
import * as EditorWorkflow from "../workflow/EditorWorkflow.ts"
import { ObjectInfo } from "../workflow/NodeSpec.ts"
import * as Template from "../workflow/Template.ts"
import type * as Files from "./files.ts"
import * as ComfyHttp from "./http.ts"
import type * as Logs from "./logs.ts"
import * as Prompts from "./prompts.ts"
import { RawServerFeatures } from "./serverFeatures.ts"
import type * as Templates from "./templates.ts"
import * as Wire from "./wire.ts"

const isPreview = ServerEvent.isAnyOf(["Preview", "UnlabeledPreview"])

const Names = Schema.Array(Schema.String)

/**
 * Direct in-fiber call signature for one `Rpc` definition: takes the decoded
 * payload and returns the procedure's `Effect` or `Stream` directly, with no
 * `RpcClient` or `RpcServer` wrapper.
 */
export type ProcedureFn<R extends Rpc.Any> = (
  payload: Rpc.Payload<R>
) => Rpc.Success<R> extends Stream.Stream<infer A, infer E, infer _Env>
  ? Stream.Stream<A, E | Rpc.Error<R>>
  : Effect.Effect<Rpc.Success<R>, Rpc.Error<R>>

/**
 * Direct in-fiber implementations for every procedure in `ComfyRpcs`.
 */
export type BackendProcedures = {
  readonly [Current in RpcGroup.Rpcs<typeof ComfyRpcs> as Current["_tag"]]: ProcedureFn<Current>
}

/** Underlying per-server services needed to build `BackendProcedures`. */
export interface BackendServices {
  readonly connection: ComfyConnection["Service"]
  readonly http: ComfyHttp.ComfyHttp["Service"]
  readonly prompts: Prompts.Prompts["Service"]
  readonly files: Files.Files["Service"]
  readonly templates: Templates.Templates["Service"]
  readonly logs: Logs.Logs["Service"]
}

/** Builds optional `Reactivity` invalidation helpers shared across single- and multi-host handlers. */
export const makeReactivity = (reactivity: Option.Option<Reactivity.Reactivity>) => {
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

  return { invalidate, mutates }
}

/**
 * Builds direct in-fiber procedure functions over one ComfyUI server's
 * services, optionally invalidating `ReactivityKeys` on writes.
 */
export const makeProcedures = (
  services: BackendServices,
  reactivity: Option.Option<Reactivity.Reactivity> = Option.none()
): BackendProcedures => {
  const { connection, files, http, logs, prompts, templates } = services
  const { getJson, postJson } = http
  const { invalidate, mutates } = makeReactivity(reactivity)

  const notifyRun = <E, R>(stream: Stream.Stream<RunEvent, E, R>): Stream.Stream<RunEvent, E, R> =>
    Option.isNone(reactivity)
      ? stream
      : stream.pipe(
          Stream.tap((event) => (RunEvent.guards.Queued(event) ? invalidate([ReactivityKeys.queue]) : Effect.void)),
          Stream.ensuring(invalidate([ReactivityKeys.queue, ReactivityKeys.history]))
        )

  return {
    GetSystemStats: () => getJson("/system_stats", SystemStats),
    GetFeatures: () => getJson("/features", RawServerFeatures),
    GetObjectInfo: ({ nodeClass }) =>
      getJson(nodeClass === undefined ? "/object_info" : `/object_info/${ComfyHttp.pathPart(nodeClass)}`, ObjectInfo),
    SearchNodes: (options) =>
      Effect.map(getJson("/object_info", ObjectInfo), (info) => Wire.searchNodes(info, options)),
    GetNodeReplacements: () =>
      getJson("/node_replacements", Wire.RawNodeReplacements).pipe(
        Effect.map((raw) => Wire.toNodeReplacements(raw)),
        // A server older than node replacements has no such route, and
        // replaces no class in the prompts it is sent.
        Effect.catchIf(
          (error) => ComfyHttp.isNotFound(error),
          () => Effect.succeed<NodeReplacements>({})
        )
      ),
    ListModelFolders: () => getJson("/models", Names),
    ListModels: ({ folder }) =>
      getJson(`/models/${ComfyHttp.pathPart(folder)}`, Names).pipe(
        Effect.catchTag("ComfyRequestError", (error) =>
          ComfyHttp.errorByStatus(error, {
            404: () => ComfyHttp.errorStatus(404, `ComfyUI has no model folder named "${folder}"`, error.body)
          })
        )
      ),
    GetModelMetadata: (model) => files.modelMetadata(model),
    ListEmbeddings: () => getJson("/embeddings", Names),
    QueuePrompt: (queueing) => prompts.queuePrompt(queueing).pipe(mutates([ReactivityKeys.queue])),
    GetQueue: () => prompts.queue,
    CancelQueued: ({ promptIds }) => postJson("/queue", { delete: promptIds }).pipe(mutates([ReactivityKeys.queue])),
    ClearQueue: () => postJson("/queue", { clear: true }).pipe(mutates([ReactivityKeys.queue])),
    Interrupt: ({ promptId }) =>
      postJson("/interrupt", { prompt_id: promptId }).pipe(mutates([ReactivityKeys.queue, ReactivityKeys.history])),
    FreeMemory: ({ freeMemory, unloadModels }) =>
      postJson("/free", { unload_models: unloadModels ?? true, free_memory: freeMemory ?? true }).pipe(
        mutates([ReactivityKeys.systemStats])
      ),
    GetHistory: (options) => prompts.history(options),
    ListJobs: (options) => prompts.listJobs(options),
    GetJob: ({ jobId }) => prompts.getJob(jobId),
    DeleteHistory: ({ promptIds }) =>
      postJson("/history", { delete: promptIds }).pipe(mutates([ReactivityKeys.history])),
    ClearHistory: () => postJson("/history", { clear: true }).pipe(mutates([ReactivityKeys.history])),
    GetImage: (ref) => files.image(ref),
    GetImageStream: (ref) => files.imageStream(ref),
    UploadImage: (uploading) => files.upload(uploading).pipe(mutates([ReactivityKeys.objectInfo])),
    UploadMask: (uploading) => files.uploadMask(uploading).pipe(mutates([ReactivityKeys.objectInfo])),
    Run: ({ workflow, ...queueing }) => notifyRun(prompts.run({ ...queueing, workflow: Effect.succeed(workflow) })),
    WatchPrompt: (watching) => prompts.watch(watching),
    QueueStatus: () => prompts.queueStatus,
    // ComfyUI's log reaches the connection while a `SubscribeLogs` runs on
    // it, and is left out here: a host guards `SubscribeLogs` more closely.
    Events: ({ previews }) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const keepTracebacks = yield* Prompts.KeepTracebacks
          const events = Stream.filter(
            Stream.fromSubscription(yield* connection.events),
            (event) => !ServerEvent.guards.Logs(event) && (previews === true || !isPreview(event))
          )
          return keepTracebacks
            ? events
            : Stream.map(events, (event) =>
                ServerEvent.guards.Other(event) ? { ...event, data: Wire.scrubTraceback(event.data) } : event
              )
        })
      ),
    SubscribeLogs: ({ backlog }) => logs.follow({ backlog }),
    DescribeTemplate: ({ settings, source, uploading }) =>
      Effect.map(templates.load(source, settings, { uploading }), (template) => Template.describe(template)),
    RunTemplate: (input) => notifyRun(templates.run(input)),
    ListWorkflows: () => files.listWorkflows,
    GetWorkflow: ({ path }) => files.readWorkflow(path, EditorWorkflow.EditorWorkflow),
    SaveWorkflow: (saving) => files.saveWorkflow(saving).pipe(mutates([ReactivityKeys.workflows])),
    MoveWorkflow: (moving) => files.moveWorkflow(moving).pipe(mutates([ReactivityKeys.workflows])),
    DeleteWorkflow: ({ path }) => files.deleteWorkflow(path).pipe(mutates([ReactivityKeys.workflows])),
    ListTemplates: () => files.listGallery
  }
}
