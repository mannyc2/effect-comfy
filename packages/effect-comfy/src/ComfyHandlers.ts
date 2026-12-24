/**
 * Implements `ComfyRpcs` against a ComfyUI server: REST for the one-shot
 * procedures, the WebSocket for `Run`, `WatchPrompt`, `QueueStatus`,
 * `Events` and `SubscribeLogs`.
 *
 * The layer needs a `ComfyConnection`. Provide it to `RpcServer` to host the
 * operations; `ComfyClient.layerFromConnection` uses it to call them
 * in-process. Writes invalidate the matching `ComfyRpcs.ReactivityKeys` in the
 * connection's `Reactivity`.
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
 * Effect's `RpcServer` opens a span for each call, named after the procedure
 * (`Run`), and the handlers add to it what a trace reader needs and nothing
 * of an app's users' data: ids, counts, sizes, flags, node classes and model
 * folders, never a workflow's values, a prompt's text, a file's bytes, a
 * file's or saved workflow's name, or an asset's name, tags, metadata or
 * content hash. A `Run`, `RunTemplate` or `WatchPrompt` adds its prompt id and
 * queue number once `Queued` reports them. Under it, the requests to ComfyUI
 * have Effect's HTTP client spans, which hide the names of `GET /view`'s files
 * and what assets are looked for by, and leave out the requests that name a
 * saved workflow or an asset's content hash in their path. A call that fails
 * ends its span with the error, whose message can quote ComfyUI's own, and that
 * can name what was sent (an unknown tag, a missing file). `ComfyTrace` makes
 * spans of a run's nodes.
 *
 * @since 0.0.0
 */
import { Effect, Layer, Record, Stream } from "effect"
import type { Rpc, RpcGroup } from "effect/rpc"
import { ComfyConnection } from "./ComfyConnection.ts"
import { ComfyRpcs } from "./ComfyRpcs.ts"
import { RunEvent, type TemplateSource } from "./ComfySchema.ts"
import * as Assets from "./internal/assets.ts"
import * as Files from "./internal/files.ts"
import * as ComfyHttp from "./internal/http.ts"
import * as Logs from "./internal/logs.ts"
import { type BackendProcedures, makeProcedures } from "./internal/operations.ts"
import * as Prompts from "./internal/prompts.ts"
import * as Templates from "./internal/templates.ts"
import type { ApiWorkflow } from "./workflow/ApiWorkflow.ts"

type Attributes = Readonly<Record<string, string | number | boolean | undefined>>

// Adds the attributes that have a value to the span of the call.
const annotate = (attributes: Attributes): Effect.Effect<void> =>
  Effect.annotateCurrentSpan(Record.filter(attributes, (value) => value !== undefined))

// What a call is asked, then what it answers.
const call = <A, E>(
  asked: Attributes,
  effect: Effect.Effect<A, E>,
  answered: (value: A) => Attributes = () => ({})
): Effect.Effect<A, E> =>
  Effect.andThen(
    annotate(asked),
    Effect.tap(effect, (value) => annotate(answered(value)))
  )

// What a run is asked, then the prompt id and queue number `Queued` reports.
const follow = <E>(asked: Attributes, events: Stream.Stream<RunEvent, E>): Stream.Stream<RunEvent, E> =>
  Stream.unwrap(
    Effect.as(
      annotate(asked),
      Stream.tap(events, (event) =>
        RunEvent.guards.Queued(event)
          ? annotate({ "comfy.prompt_id": event.promptId, "comfy.queue_number": event.queueNumber })
          : Effect.void
      )
    )
  )

// How a workflow is queued, the same for `QueuePrompt`, `Run` and `RunTemplate`.
const queueing = (asked: {
  readonly promptId?: string | undefined
  readonly front?: boolean | undefined
  readonly outputs?: ReadonlyArray<string> | undefined
}): Attributes => ({
  "comfy.prompt_id": asked.promptId,
  "comfy.front": asked.front,
  "comfy.output_count": asked.outputs?.length
})

const nodeCount = (workflow: ApiWorkflow): Attributes => ({ "comfy.node_count": Record.size(workflow) })

// Where a template comes from, by kind: its path or gallery name is the user's.
const kindOf = ({ _tag: kind }: TemplateSource): string => kind

const annotated = (procedures: BackendProcedures): BackendProcedures => ({
  ...procedures,
  GetSystemStats: (payload) =>
    call({}, procedures.GetSystemStats(payload), (stats) => ({
      "comfy.version": stats.system.comfyui_version,
      "comfy.device_count": stats.devices.length
    })),
  GetFeatures: (payload) =>
    call({}, procedures.GetFeatures(payload), (features) => ({
      "comfy.feature_count": Record.size(features),
      "comfy.max_upload_size": features.max_upload_size
    })),
  GetNodeReplacements: (payload) =>
    call({}, procedures.GetNodeReplacements(payload), (replacements) => ({
      "comfy.replaced_class_count": Record.size(replacements)
    })),
  GetObjectInfo: (payload) =>
    call({ "comfy.node_class": payload.nodeClass }, procedures.GetObjectInfo(payload), (info) => ({
      "comfy.class_count": Record.size(info)
    })),
  // The query and category are what a user typed.
  SearchNodes: (payload) =>
    call(
      { "comfy.limit": payload.limit, "comfy.output_only": payload.outputOnly },
      procedures.SearchNodes(payload),
      (found) => ({ "comfy.match_count": found.total, "comfy.result_count": found.nodes.length })
    ),
  ListModelFolders: (payload) =>
    call({}, procedures.ListModelFolders(payload), (folders) => ({ "comfy.folder_count": folders.length })),
  ListModels: (payload) =>
    call({ "comfy.model_folder": payload.folder }, procedures.ListModels(payload), (models) => ({
      "comfy.model_count": models.length
    })),
  ListEmbeddings: (payload) =>
    call({}, procedures.ListEmbeddings(payload), (embeddings) => ({ "comfy.embedding_count": embeddings.length })),
  QueuePrompt: (payload) =>
    call({ ...queueing(payload), ...nodeCount(payload.workflow) }, procedures.QueuePrompt(payload), (queued) => ({
      "comfy.prompt_id": queued.promptId,
      "comfy.queue_number": queued.queueNumber,
      "comfy.node_error_count": queued.nodeErrors === undefined ? undefined : Record.size(queued.nodeErrors)
    })),
  GetQueue: (payload) =>
    call({}, procedures.GetQueue(payload), (queue) => ({
      "comfy.running_count": queue.running.length,
      "comfy.pending_count": queue.pending.length
    })),
  CancelQueued: (payload) => call({ "comfy.prompt_count": payload.promptIds.length }, procedures.CancelQueued(payload)),
  Interrupt: (payload) => call({ "comfy.prompt_id": payload.promptId }, procedures.Interrupt(payload)),
  FreeMemory: (payload) =>
    call(
      { "comfy.unload_models": payload.unloadModels, "comfy.free_memory": payload.freeMemory },
      procedures.FreeMemory(payload)
    ),
  GetHistory: (payload) =>
    call(
      { "comfy.prompt_id": payload.promptId, "comfy.max_items": payload.maxItems },
      procedures.GetHistory(payload),
      (entries) => ({ "comfy.entry_count": entries.length })
    ),
  ListJobs: (payload) =>
    call({ "comfy.offset": payload.offset, "comfy.limit": payload.limit }, procedures.ListJobs(payload), (page) => ({
      "comfy.job_count": page.jobs.length,
      "comfy.job_total": page.pagination.total
    })),
  GetJob: (payload) => call({ "comfy.prompt_id": payload.promptId }, procedures.GetJob(payload)),
  DeleteHistory: (payload) =>
    call({ "comfy.prompt_count": payload.promptIds.length }, procedures.DeleteHistory(payload)),
  // Not the file's name or subfolder.
  GetImage: (payload) =>
    call(
      { "comfy.folder_type": payload.type, "comfy.channel": payload.channel },
      procedures.GetImage(payload),
      (bytes) => ({ "comfy.size_bytes": bytes.length })
    ),
  GetImageStream: (payload) =>
    Stream.unwrap(
      Effect.as(
        annotate({ "comfy.folder_type": payload.type, "comfy.channel": payload.channel }),
        procedures.GetImageStream(payload)
      )
    ),
  // Not the model's file name.
  GetModelMetadata: (payload) => call({ "comfy.model_folder": payload.folder }, procedures.GetModelMetadata(payload)),
  UploadImage: (payload) =>
    call(
      {
        "comfy.size_bytes": payload.image.length,
        "comfy.folder_type": payload.type,
        "comfy.overwrite": payload.overwrite
      },
      procedures.UploadImage(payload)
    ),
  UploadMask: (payload) =>
    call(
      {
        "comfy.size_bytes": payload.image.length,
        "comfy.folder_type": payload.type,
        "comfy.overwrite": payload.overwrite
      },
      procedures.UploadMask(payload)
    ),
  Run: (payload) =>
    follow(
      { ...queueing(payload), ...nodeCount(payload.workflow), "comfy.previews": payload.previews },
      procedures.Run(payload)
    ),
  WatchPrompt: (payload) =>
    follow(
      { "comfy.prompt_id": payload.promptId, "comfy.previews": payload.previews },
      procedures.WatchPrompt(payload)
    ),
  Events: (payload) =>
    Stream.unwrap(Effect.as(annotate({ "comfy.previews": payload.previews }), procedures.Events(payload))),
  // Not the log's text, which can hold prompts and file paths.
  SubscribeLogs: (payload) =>
    Stream.unwrap(Effect.as(annotate({ "comfy.backlog": payload.backlog }), procedures.SubscribeLogs(payload))),
  DescribeTemplate: (payload) =>
    call(
      { "comfy.template_source": kindOf(payload.source), "comfy.uploading_count": payload.uploading?.length },
      procedures.DescribeTemplate(payload),
      (description) => ({
        "comfy.parameter_count": description.parameters.length,
        "comfy.output_count": description.outputs.length
      })
    ),
  RunTemplate: (payload) =>
    follow(
      {
        ...queueing(payload),
        "comfy.template_source": kindOf(payload.source),
        "comfy.param_count": payload.params === undefined ? undefined : Record.size(payload.params),
        "comfy.upload_count": payload.uploads === undefined ? undefined : Record.size(payload.uploads),
        "comfy.randomize_seeds": payload.randomizeSeeds,
        "comfy.previews": payload.previews
      },
      procedures.RunTemplate(payload)
    ),
  ListWorkflows: (payload) =>
    call({}, procedures.ListWorkflows(payload), (workflows) => ({ "comfy.workflow_count": workflows.length })),
  SaveWorkflow: (payload) => call({ "comfy.overwrite": payload.overwrite }, procedures.SaveWorkflow(payload)),
  MoveWorkflow: (payload) => call({ "comfy.overwrite": payload.overwrite }, procedures.MoveWorkflow(payload)),
  ListTemplates: (payload) =>
    call({}, procedures.ListTemplates(payload), (templates) => ({ "comfy.template_count": templates.length })),
  // Of an asset, its id and counts, but not its content hash, name, tags or
  // metadata, nor the name or tags looked for, nor a cursor, which can hold a name.
  ListAssets: (payload) =>
    call(
      { "comfy.offset": payload.offset, "comfy.limit": payload.limit, "comfy.sort_by": payload.sortBy },
      procedures.ListAssets(payload),
      (page) => ({ "comfy.asset_count": page.assets.length, "comfy.asset_total": page.total })
    ),
  GetAsset: (payload) =>
    call({ "comfy.asset_id": payload.id }, procedures.GetAsset(payload), (asset) => ({
      "comfy.size_bytes": asset.size
    })),
  GetAssetContent: (payload) =>
    call({ "comfy.asset_id": payload.id }, procedures.GetAssetContent(payload), (bytes) => ({
      "comfy.size_bytes": bytes.length
    })),
  GetAssetContentStream: (payload) =>
    Stream.unwrap(Effect.as(annotate({ "comfy.asset_id": payload.id }), procedures.GetAssetContentStream(payload))),
  HasAssetHash: (payload) =>
    call({}, procedures.HasAssetHash(payload), (found) => ({
      "comfy.asset_found": found
    })),
  UploadAsset: (payload) =>
    call(
      { "comfy.size_bytes": payload.content.length, "comfy.tag_count": payload.tags.length },
      procedures.UploadAsset(payload),
      (asset) => ({ "comfy.asset_id": asset.id })
    ),
  CreateAssetFromHash: (payload) =>
    call({ "comfy.tag_count": payload.tags?.length }, procedures.CreateAssetFromHash(payload), (asset) => ({
      "comfy.asset_id": asset.id
    })),
  UpdateAsset: (payload) => call({ "comfy.asset_id": payload.id }, procedures.UpdateAsset(payload)),
  DeleteAsset: (payload) => call({ "comfy.asset_id": payload.id }, procedures.DeleteAsset(payload)),
  ListAssetTags: (payload) =>
    call(
      { "comfy.offset": payload.offset, "comfy.limit": payload.limit },
      procedures.ListAssetTags(payload),
      (page) => ({ "comfy.tag_count": page.tags.length, "comfy.tag_total": page.total })
    ),
  RefineAssetTags: (payload) =>
    call({ "comfy.limit": payload.limit }, procedures.RefineAssetTags(payload), (tags) => ({
      "comfy.tag_count": tags.length
    })),
  AddAssetTags: (payload) =>
    call(
      { "comfy.asset_id": payload.id, "comfy.tag_count": payload.tags.length },
      procedures.AddAssetTags(payload),
      (changed) => ({ "comfy.changed_count": changed.added.length })
    ),
  RemoveAssetTags: (payload) =>
    call(
      { "comfy.asset_id": payload.id, "comfy.tag_count": payload.tags.length },
      procedures.RemoveAssetTags(payload),
      (changed) => ({ "comfy.changed_count": changed.removed.length })
    )
})

const handlers = ComfyRpcs.toLayer(
  Effect.gen(function* () {
    const connection = yield* ComfyConnection
    const http = yield* ComfyHttp.ComfyHttp
    const prompts = yield* Prompts.Prompts
    const files = yield* Files.Files
    const assets = yield* Assets.Assets
    const templates = yield* Templates.Templates
    const logs = yield* Logs.Logs

    return ComfyRpcs.of(annotated(makeProcedures({ connection, http, prompts, files, assets, templates, logs })))
  })
)

// The services the handlers are written with, all over one connection.
const services = Templates.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(Prompts.layer, Files.layer, Assets.layer, Logs.layer)),
  Layer.provideMerge(ComfyHttp.layer)
)

/**
 * @since 0.0.0
 * @category layers
 */
export const layer: Layer.Layer<Rpc.ToHandler<RpcGroup.Rpcs<typeof ComfyRpcs>>, never, ComfyConnection> = handlers.pipe(
  Layer.provide(services)
)
