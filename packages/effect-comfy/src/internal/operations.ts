/**
 * Direct in-fiber implementations of every procedure in `ComfyRpcs`, shared by
 * `ComfyHandlers` (single server) and `effect-comfy/pool`'s `ComfyBackends`
 * (per-backend handles with no inner RPC hop so `Prompts.CallerGone` and fiber
 * context propagate directly).
 */
import { Array, Effect, Schema, Stream } from "effect"
import type { Reactivity } from "effect/reactivity"
import type { Rpc, RpcGroup } from "effect/rpc"
import type { ComfyConnection } from "../ComfyConnection.ts"
import { PromptValidationError } from "../ComfyError.ts"
import { ServerEvent } from "../ComfyEvents.ts"
import { type ComfyRpcs, ReactivityKeys } from "../ComfyRpcs.ts"
import { type AssetId, type NodeReplacements, RunEvent, SystemStats } from "../ComfySchema.ts"
import type { ApiWorkflow } from "../workflow/ApiWorkflow.ts"
import * as EditorWorkflow from "../workflow/EditorWorkflow.ts"
import { ObjectInfo } from "../workflow/NodeSpec.ts"
import * as Template from "../workflow/Template.ts"
import type * as Assets from "./assets.ts"
import type * as Files from "./files.ts"
import * as ComfyHttp from "./http.ts"
import type * as Logs from "./logs.ts"
import type * as NodeClasses from "./nodeClasses.ts"
import * as Prompts from "./prompts.ts"
import { RawServerFeatures } from "./serverFeatures.ts"
import { suggestNodes } from "./suggestNodes.ts"
import type * as Templates from "./templates.ts"
import { searchTemplates } from "./templateSearch.ts"
import * as Wire from "./wire.ts"

const isPreview = ServerEvent.isAnyOf(["Preview", "UnlabeledPreview"])

const Names = Schema.Array(Schema.String)

// ComfyUI answers a workflow as its editor saves it with a bare 500, which
// reads as a server in trouble that another try might find well.
const editorFormat = new PromptValidationError({
  errorType: "editor_format",
  message:
    "This workflow is as ComfyUI's editor saves it, and this call takes ComfyUI's API format. Run the file with RunTemplate, which takes both, turn it into the API format with EditorWorkflow.toApi, or export it from ComfyUI with File > Export (API)",
  nodeErrors: {}
})

// Asked before anything else, so a ComfyUI that is started when needed is not
// started for it.
const inApiFormat = (workflow: ApiWorkflow) => (EditorWorkflow.isEditorFormat(workflow) ? editorFormat : Effect.void)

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
  readonly assets: Assets.Assets["Service"]
  readonly nodeClasses: NodeClasses.NodeClasses["Service"]
  readonly templates: Templates.Templates["Service"]
  readonly logs: Logs.Logs["Service"]
}

/** What an invalidation takes: keys, or each key with the ids under it that changed. */
type Changed = ReadonlyArray<string> | Readonly<Record<string, ReadonlyArray<string>>>

/** `Reactivity.mutation`, last in a pipe: invalidates `changed` when the effect succeeds. */
export const mutates =
  (reactivity: Reactivity.Reactivity, changed: Changed) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    reactivity.mutation(changed, effect)

// A new asset can be a file `LoadImage` and its like list, and a model.
const createdWith = (tags: ReadonlyArray<string> | undefined): ReadonlyArray<string> => [
  ReactivityKeys.assets,
  ReactivityKeys.assetTags,
  ReactivityKeys.objectInfo,
  ...(tags !== undefined && Array.contains(tags, "models") ? [ReactivityKeys.models] : [])
]

// One asset changed. Queries keyed on `assets` hear of it, and those keyed on
// `comfy/assets:<id>` with this id, but not with another.
const changedAsset = (id: AssetId): Changed => ({ [ReactivityKeys.assets]: [id], [ReactivityKeys.assetTags]: [] })

/**
 * Builds direct in-fiber procedure functions over one ComfyUI server's
 * services. Every write invalidates the `ReactivityKeys` of what it changes
 * in the connection's `Reactivity`, so a pool's handles need nothing more.
 */
export const makeProcedures = (services: BackendServices): BackendProcedures => {
  const { assets, connection, files, http, logs, nodeClasses, prompts, templates } = services
  const { getJson, postJson } = http
  const { reactivity } = connection
  const mutating = (changed: Changed) => mutates(reactivity, changed)

  // A run's outputs become assets when ComfyUI's Assets API is on. The
  // finalizer is added before `stream` opens, so it runs after the one that
  // cancels an interrupted run, and listeners read what the cancel left. It
  // invalidates however the run ended, also without a `Queued`: a prompt that
  // had already finished gives none, and neither does a run interrupted as
  // ComfyUI accepts it. A rejected run costs a read that finds nothing new.
  const notifyRun = <E, R>(stream: Stream.Stream<RunEvent, E, R>): Stream.Stream<RunEvent, E, R> =>
    Stream.unwrap(
      Effect.as(
        Effect.addFinalizer(() =>
          reactivity.invalidate([
            ReactivityKeys.queue,
            ReactivityKeys.history,
            ReactivityKeys.assets,
            ReactivityKeys.assetTags
          ])
        ),
        Stream.tap(stream, (event) =>
          RunEvent.guards.Queued(event) ? reactivity.invalidate([ReactivityKeys.queue]) : Effect.void
        )
      )
    )

  // `/upload/image` and `/upload/mask` record an asset too.
  const storing = mutating([ReactivityKeys.objectInfo, ReactivityKeys.assets, ReactivityKeys.assetTags])

  return {
    GetSystemStats: () => getJson("/api/system_stats", SystemStats),
    GetFeatures: () => getJson("/api/features", RawServerFeatures),
    GetObjectInfo: ({ nodeClass }) =>
      nodeClass === undefined ? getJson("/api/object_info", ObjectInfo) : nodeClasses.definitionOf(nodeClass),
    SearchNodes: (options) =>
      Effect.map(getJson("/api/object_info", ObjectInfo), (info) => Wire.searchNodes(info, options)),
    SuggestNodes: (asked) =>
      Effect.flatMap(getJson("/api/object_info", ObjectInfo), (info) => suggestNodes(info, asked)),
    GetNodeReplacements: () =>
      getJson("/api/node_replacements", Wire.RawNodeReplacements).pipe(
        Effect.map((raw) => Wire.toNodeReplacements(raw)),
        // A server older than node replacements has no such route, and
        // replaces no class in the prompts it is sent.
        Effect.catchIf(
          (error) => ComfyHttp.isNotFound(error),
          () => Effect.succeed<NodeReplacements>({})
        )
      ),
    ListModelFolders: () => getJson("/api/models", Names),
    ListModels: ({ folder }) =>
      getJson(`/api/models/${ComfyHttp.pathPart(folder)}`, Names).pipe(
        Effect.catchTag("ComfyRequestError", (error) =>
          ComfyHttp.errorByStatus(error, {
            404: () => ComfyHttp.errorStatus(404, `ComfyUI has no model folder named "${folder}"`, error.body)
          })
        )
      ),
    GetModelMetadata: (model) => files.modelMetadata(model),
    ListEmbeddings: () => getJson("/api/embeddings", Names),
    QueuePrompt: (queueing) =>
      Effect.andThen(inApiFormat(queueing.workflow), prompts.queuePrompt(queueing)).pipe(
        mutating([ReactivityKeys.queue])
      ),
    GetQueue: () => prompts.queue,
    CancelQueued: ({ promptIds }) =>
      postJson("/api/queue", { delete: promptIds }).pipe(mutating([ReactivityKeys.queue])),
    ClearQueue: () => postJson("/api/queue", { clear: true }).pipe(mutating([ReactivityKeys.queue])),
    Interrupt: ({ promptId }) =>
      postJson("/api/interrupt", { prompt_id: promptId }).pipe(
        mutating([ReactivityKeys.queue, ReactivityKeys.history])
      ),
    FreeMemory: ({ freeMemory, unloadModels }) =>
      postJson("/api/free", { unload_models: unloadModels ?? true, free_memory: freeMemory ?? true }).pipe(
        mutating([ReactivityKeys.systemStats, ReactivityKeys.vram])
      ),
    GetHistory: (options) => prompts.history(options),
    ListJobs: (options) => prompts.listJobs(options),
    GetJob: ({ promptId }) => prompts.getJob(promptId),
    DeleteHistory: ({ promptIds }) =>
      postJson("/api/history", { delete: promptIds }).pipe(mutating([ReactivityKeys.history])),
    ClearHistory: () => postJson("/api/history", { clear: true }).pipe(mutating([ReactivityKeys.history])),
    GetImage: (ref) => files.image(ref),
    GetImageStream: (ref) => files.imageStream(ref),
    UploadImage: (uploading) => files.upload(uploading).pipe(storing),
    UploadMask: (uploading) => files.uploadMask(uploading).pipe(storing),
    Run: ({ extraData, workflow, ...queueing }) =>
      Stream.unwrap(
        Effect.as(
          inApiFormat(workflow),
          notifyRun(prompts.run({ ...queueing, prompt: Effect.succeed({ workflow, extraData }) }))
        )
      ),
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
    SaveWorkflow: (saving) => files.saveWorkflow(saving).pipe(mutating([ReactivityKeys.workflows])),
    MoveWorkflow: (moving) => files.moveWorkflow(moving).pipe(mutating([ReactivityKeys.workflows])),
    DeleteWorkflow: ({ path }) => files.deleteWorkflow(path).pipe(mutating([ReactivityKeys.workflows])),
    ListTemplates: () => files.listGallery,
    SearchTemplates: (options) => Effect.map(files.listGallery, (gallery) => searchTemplates(gallery, options)),
    ListAssets: (query) => assets.list(query),
    GetAsset: ({ id }) => assets.get(id),
    GetAssetContent: ({ id }) => assets.content(id),
    GetAssetContentStream: ({ id }) => assets.contentStream(id),
    HasAssetHash: ({ hash }) => assets.hasHash(hash),
    UploadAsset: (upload) => assets.upload(upload).pipe(mutating(createdWith(upload.tags))),
    CreateAssetFromHash: (options) => assets.fromHash(options).pipe(mutating(createdWith(options.tags))),
    UpdateAsset: (update) => assets.update(update).pipe(mutating(changedAsset(update.id))),
    DeleteAsset: ({ id }) => assets.remove(id).pipe(mutating(changedAsset(id))),
    ListAssetTags: (query) => assets.tags(query),
    RefineAssetTags: (query) => assets.refineTags(query),
    AddAssetTags: ({ id, tags }) => assets.addTags(id, tags).pipe(mutating(changedAsset(id))),
    RemoveAssetTags: ({ id, tags }) => assets.removeTags(id, tags).pipe(mutating(changedAsset(id)))
  }
}
