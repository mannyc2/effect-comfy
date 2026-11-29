/**
 * Implements `ComfyRpcs` against a ComfyUI server: REST for the one-shot
 * procedures, the WebSocket for `Run`, `WatchPrompt` and `QueueStatus`.
 *
 * The layer needs a `ComfyConnection`. Provide it to `RpcServer` to host the
 * operations, or to `RpcTest.makeClient` to call them in-process (that is
 * what `ComfyClient.layer` does).
 *
 * Queueing is safe to retry. Every workflow is sent with a prompt id (the
 * caller's, or a fresh UUID). When `POST /prompt` fails in transit, so that
 * ComfyUI may or may not have queued it, the handler looks the id up in the
 * queue and history and posts once more only when it is in neither.
 *
 * A stream follows a prompt from the WebSocket events ComfyUI sends to this
 * connection's client id, and decides how it ended from `GET /history`, which
 * ComfyUI writes before it reports the prompt finished. History is checked
 * again whenever the queue changes or the socket reconnects, so a prompt
 * whose events were missed still ends.
 *
 * Templates are checked against the node classes they use, fetched one class
 * at a time from `GET /object_info/{class}` and cached until the socket
 * reconnects, since a restarted server may have other custom nodes or models.
 *
 * @since 0.0.0
 */
import {
  Array,
  Cache,
  DateTime,
  Duration,
  Effect,
  Equivalence,
  Exit,
  type Layer,
  Option,
  Order,
  Predicate,
  PubSub,
  Record,
  Ref,
  Result,
  Schema,
  Stream,
  String
} from "effect"
import { type HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http"
import type { Rpc, RpcGroup } from "effect/rpc"
import { ComfyConnection } from "./ComfyConnection.ts"
import { ServerEvent } from "./ComfyEvents.ts"
import {
  ComfyRequestError,
  ComfyRpcs,
  type GalleryEntry,
  type HistoryEntry,
  ImageRef,
  NodeDefinition,
  NodeOutput,
  PromptNotFound,
  PromptValidationError,
  type Queue,
  type QueuedPrompt,
  RunEvent,
  RunFailed,
  RunInterrupted,
  SystemStats,
  TemplateSource,
  type Upload,
  Workflow,
  type WorkflowEntry,
  WorkflowExists,
  WorkflowNotFound,
  WorkflowPath
} from "./ComfyRpcs.ts"
import * as EditorWorkflow from "./EditorWorkflow.ts"
import { secureRandom } from "./internal/random.ts"
import * as NodeSpec from "./NodeSpec.ts"
import * as Template from "./Template.ts"

// -----------------------------------------------------------------------------
// ComfyUI's wire shapes
// -----------------------------------------------------------------------------

const PromptAccepted = Schema.Struct({ prompt_id: Schema.String, number: Schema.Finite })

const PromptRejected = Schema.Struct({
  error: Schema.Struct({ type: Schema.String, message: Schema.String }),
  node_errors: Schema.Record(Schema.String, Schema.Unknown)
})

// A queue entry or a history entry's `prompt`: [number, prompt id, prompt, extra_data, outputs].
const QueueItem = Schema.TupleWithRest(Schema.Tuple([Schema.Finite, Schema.String]), [Schema.Unknown])

const RawQueue = Schema.Struct({
  queue_running: Schema.Array(QueueItem),
  queue_pending: Schema.Array(QueueItem)
})

// A queue item's extra_data: who queued it.
const ExtraData = Schema.Struct({ client_id: Schema.optional(Schema.NullOr(Schema.String)) })

const RawHistoryItem = Schema.Struct({
  prompt: QueueItem,
  outputs: Schema.optional(Schema.Record(Schema.String, NodeOutput)),
  status: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        status_str: Schema.String,
        messages: Schema.optional(Schema.Array(Schema.Tuple([Schema.String, Schema.Unknown])))
      })
    )
  )
})

const RawHistory = Schema.Record(Schema.String, RawHistoryItem)

const RawExecutionError = Schema.Struct({
  node_id: Schema.optional(Schema.NullOr(Schema.String)),
  node_type: Schema.optional(Schema.NullOr(Schema.String)),
  exception_type: Schema.optional(Schema.String),
  exception_message: Schema.optional(Schema.String)
})

// An entry of `GET /v2/userdata`: `path` is relative to the user's folder,
// `modified` in seconds.
const RawUserFile = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  type: Schema.Literals(["file", "directory"]),
  size: Schema.optional(Schema.Finite),
  modified: Schema.optional(Schema.Finite)
})

// `GET /templates/index.json`: ComfyUI's templates, in groups.
const RawGalleryIndex = Schema.Array(
  Schema.Struct({
    title: Schema.optional(Schema.String),
    templates: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        title: Schema.optional(Schema.String),
        description: Schema.optional(Schema.String),
        mediaType: Schema.optional(Schema.String)
      })
    )
  })
)

// `GET /api/workflow_templates`: custom node folder to workflow names.
const RawCustomTemplates = Schema.Record(Schema.String, Schema.Array(Schema.String))

const RawUploaded = Schema.Struct({
  name: Schema.String,
  subfolder: Schema.String,
  type: Schema.Literals(["output", "input", "temp"])
})

// -----------------------------------------------------------------------------
// Pure helpers
// -----------------------------------------------------------------------------

type Finished = typeof HistoryEntry.Type
type QueueValue = typeof Queue.Type

// Keeps the HTTP status, when there was a response, so callers can tell a 404 from an outage.
const requestError = (cause: {
  readonly message: string
  readonly response?: { readonly status: number } | undefined
}) => new ComfyRequestError({ message: cause.message, status: cause.response?.status })

// The request may have reached ComfyUI before the connection failed.
const isOutcomeUnknown = (error: HttpClientError.HttpClientError) => Predicate.isTagged(error.reason, "TransportError")

const decodeJson =
  <S extends Schema.Codec<unknown, unknown>>(schema: S) =>
  (response: HttpClientResponse.HttpClientResponse) =>
    HttpClientResponse.schemaBodyJson(schema)(response).pipe(
      Effect.mapError((error) => new ComfyRequestError({ message: error.message, status: response.status }))
    )

const undefinedIfNull = <A>(value: A | null | undefined): A | undefined => value ?? undefined

const byQueueOrder = Order.Struct({ number: Order.Number, promptId: Order.String })

const toEntries = (items: ReadonlyArray<typeof QueueItem.Type>) =>
  Array.sort(
    Array.map(items, ([number, promptId]) => ({ promptId, number })),
    byQueueOrder
  )

const toQueue = (raw: typeof RawQueue.Type): QueueValue => ({
  running: toEntries(raw.queue_running),
  // ComfyUI keeps pending prompts in a heap; sort them into the order they will run.
  pending: toEntries(raw.queue_pending)
})

const sameIds = Array.makeEquivalence(Equivalence.Struct({ promptId: Equivalence.String }))
const sameQueue: Equivalence.Equivalence<QueueValue> = Equivalence.Struct({ running: sameIds, pending: sameIds })

const toHistoryEntry = (promptId: string, raw: typeof RawHistoryItem.Type): Finished => {
  const messages = raw.status?.messages ?? []
  const message = (type: string) =>
    Option.map(
      Array.findFirst(messages, ([name]) => name === type),
      ([, data]) => data
    )
  const outputs = raw.outputs ?? {}
  const number = raw.prompt[0]
  if (raw.status?.status_str === "success") {
    return { promptId, number, status: "success", outputs }
  }
  // ComfyUI records an interrupt as an error with an `execution_interrupted` message.
  const interrupted = message("execution_interrupted")
  const error = Option.orElse(interrupted, () => message("execution_error")).pipe(
    Option.flatMap(Schema.decodeUnknownOption(RawExecutionError)),
    Option.getOrElse((): typeof RawExecutionError.Type => ({}))
  )
  return {
    promptId,
    number,
    status: Option.isSome(interrupted) ? "interrupted" : "error",
    outputs,
    error: {
      nodeId: undefinedIfNull(error.node_id),
      nodeType: undefinedIfNull(error.node_type),
      exceptionType: error.exception_type,
      message: Option.isSome(interrupted)
        ? "The prompt was interrupted"
        : (error.exception_message ?? "ComfyUI reported the prompt as failed")
    }
  }
}

// What following a prompt yields: an event, or how the prompt failed. A
// failure is a value until the stream has emitted everything before it.
type Step = RunEvent | RunFailed | RunInterrupted

const isFailure = (step: Step): step is RunFailed | RunInterrupted =>
  Predicate.isTagged(step, "RunFailed") || Predicate.isTagged(step, "RunInterrupted")

const isLast = (step: Step): boolean => isFailure(step) || RunEvent.guards.Succeeded(step)

const toEffect = (step: Step): Effect.Effect<RunEvent, RunFailed | RunInterrupted> =>
  isFailure(step) ? Effect.fail(step) : Effect.succeed(step)

// How a finished prompt ends a stream: its outputs, or the matching failure.
const finish = (entry: Finished): Step => {
  if (entry.status === "success") {
    return RunEvent.cases.Succeeded.make({ promptId: entry.promptId, outputs: entry.outputs })
  }
  if (entry.status === "interrupted") {
    return new RunInterrupted({ promptId: entry.promptId, nodeId: entry.error?.nodeId })
  }
  return new RunFailed({
    promptId: entry.promptId,
    nodeId: entry.error?.nodeId,
    nodeType: entry.error?.nodeType,
    exceptionType: entry.error?.exceptionType,
    message: entry.error?.message ?? "ComfyUI reported the prompt as failed"
  })
}

const none: ReadonlyArray<Step> = []

// The prompt a stream follows. `own` is true when this connection queued it,
// so ComfyUI sends its events here.
interface Followed {
  readonly promptId: string
  readonly previews: boolean
  readonly own: boolean
}

// What `queuePrompt` and `run` take. `outputs` are node ids to run, with what
// they depend on, instead of every output node.
interface Queueing {
  readonly workflow: Workflow
  readonly front?: boolean | undefined
  readonly promptId?: string | undefined
  readonly outputs?: ReadonlyArray<string> | undefined
}

// How many node classes are fetched at once for a template.
const SPEC_CONCURRENCY = 8

// More node classes than any server has, so the cache never evicts in use.
const SPEC_CAPACITY = 4096

// The value an input takes for an uploaded file: its path in the input folder.
const uploadedName = (ref: typeof ImageRef.Type) =>
  ref.subfolder === "" ? ref.filename : `${ref.subfolder}/${ref.filename}`

// Where the editor saves workflows in a user's folder.
const WORKFLOWS = "workflows/"

const isWorkflowPath = Schema.is(WorkflowPath)

// The files a `WorkflowPath` can name, so every path listed can be read,
// moved and deleted: no folders, the editor's hidden files, or other files.
const toWorkflowEntry = (file: typeof RawUserFile.Type): Result.Result<typeof WorkflowEntry.Type, void> => {
  const path = String.slice(WORKFLOWS.length)(file.path)
  return file.type === "file" && String.startsWith(WORKFLOWS)(file.path) && isWorkflowPath(path)
    ? Result.succeed({
        path,
        size: file.size,
        modified: file.modified === undefined ? undefined : DateTime.makeUnsafe(Math.round(file.modified * 1000))
      })
    : Result.failVoid
}

// ComfyUI's own default is to overwrite; ours is not to.
const writeParams = (overwrite: boolean | undefined) => ({
  overwrite: overwrite === true ? "true" : "false",
  full_info: "true"
})

// What `POST /userdata/...?full_info=true` answers, `modified` in milliseconds.
const RawFileInfo = Schema.Struct({ size: Schema.Finite, modified: Schema.Finite })

const savedEntry =
  (path: string) =>
  (info: typeof RawFileInfo.Type): typeof WorkflowEntry.Type => ({
    path,
    size: info.size,
    modified: DateTime.makeUnsafe(info.modified)
  })

const toGalleryEntries = (
  index: typeof RawGalleryIndex.Type,
  custom: typeof RawCustomTemplates.Type
): ReadonlyArray<typeof GalleryEntry.Type> => [
  ...Array.flatMap(index, (group) => Array.map(group.templates, (template) => ({ ...template, group: group.title }))),
  ...Array.flatMap(Record.toEntries(custom), ([module, names]) => Array.map(names, (name) => ({ name, module })))
]

// The address of a file in the user's folder: one path segment, so `/` is
// sent as `%2F`.
const userFile = (path: string) => `/userdata/${encodeURIComponent(path)}`

const isNotFound = (error: ComfyRequestError) => error.status === 404

// Replaces a failed request with the error its status stands for.
const errorByStatus =
  <E>(errors: Readonly<Partial<Record<number, () => E>>>) =>
  (error: ComfyRequestError): Effect.Effect<never, ComfyRequestError | E> => {
    const make = error.status === undefined ? undefined : errors[error.status]
    return Effect.fail(make === undefined ? error : make())
  }

// Drops the events already buffered.
const drain = (subscription: PubSub.Subscription<ServerEvent>) => PubSub.takeUpTo(subscription, Number.MAX_SAFE_INTEGER)

// -----------------------------------------------------------------------------
// Layer
// -----------------------------------------------------------------------------

/**
 * @since 0.0.0
 * @category layers
 */
export const layer: Layer.Layer<
  Rpc.ToHandler<RpcGroup.Rpcs<typeof ComfyRpcs>>,
  never,
  ComfyConnection
> = ComfyRpcs.toLayer(
  Effect.gen(function* () {
    const connection = yield* ComfyConnection
    const http = connection.http
    const random = yield* secureRandom

    const execute = (request: HttpClientRequest.HttpClientRequest) =>
      http.execute(request).pipe(Effect.flatMap(HttpClientResponse.filterStatusOk), Effect.mapError(requestError))

    const getJson = <S extends Schema.Codec<unknown, unknown>>(
      path: string,
      schema: S,
      params?: Record<string, string>
    ) =>
      execute(HttpClientRequest.get(path, params === undefined ? undefined : { urlParams: params })).pipe(
        Effect.flatMap(decodeJson(schema))
      )

    const postJson = (path: string, body: unknown) =>
      execute(HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post(path), body)).pipe(Effect.asVoid)

    const getRawQueue = getJson("/queue", RawQueue)
    const getQueue = Effect.map(getRawQueue, toQueue)

    const getHistoryEntry = (promptId: string) =>
      Effect.map(getJson(`/history/${encodeURIComponent(promptId)}`, RawHistory), (history) =>
        Option.map(Option.fromUndefinedOr(history[promptId]), (raw) => toHistoryEntry(promptId, raw))
      )

    // ---------------------------------------------------------------------
    // Queueing
    // ---------------------------------------------------------------------

    // Where a prompt id is queued, if anywhere, and whether this connection queued it.
    const findQueued = (promptId: string) =>
      Effect.map(getRawQueue, (queue) =>
        Option.map(
          Array.findFirst([...queue.queue_running, ...queue.queue_pending], (item) => item[1] === promptId),
          (item) => ({
            entry: { promptId, number: item[0] },
            own: Option.exists(
              Schema.decodeUnknownOption(ExtraData)(item[3]),
              (extra) => extra.client_id === connection.clientId
            )
          })
        )
      )

    const post = Effect.fnUntraced(function* (body: {
      readonly prompt: Workflow
      readonly front: boolean | undefined
      readonly prompt_id: string
      readonly client_id: string
      readonly partial_execution_targets: ReadonlyArray<string> | undefined
    }): Effect.fn.Return<
      typeof QueuedPrompt.Type,
      HttpClientError.HttpClientError | ComfyRequestError | PromptValidationError
    > {
      const response = yield* http.execute(HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/prompt"), body))
      if (response.status === 400) {
        const rejected = yield* decodeJson(PromptRejected)(response)
        return yield* new PromptValidationError({
          message: rejected.error.message,
          errorType: rejected.error.type,
          nodeErrors: rejected.node_errors
        })
      }
      const accepted = yield* HttpClientResponse.filterStatusOk(response).pipe(
        Effect.flatMap(decodeJson(PromptAccepted))
      )
      return { promptId: accepted.prompt_id, number: accepted.number }
    })

    const queuePrompt = Effect.fnUntraced(function* (
      payload: Queueing
    ): Effect.fn.Return<typeof QueuedPrompt.Type, ComfyRequestError | PromptValidationError> {
      const promptId = payload.promptId ?? (yield* random.uuidV4())
      const body = {
        prompt: payload.workflow,
        front: payload.front,
        prompt_id: promptId,
        // Prompt events go only to the socket with this client id.
        client_id: connection.clientId,
        partial_execution_targets: payload.outputs
      }
      const retry = Effect.gen(function* () {
        const queued = yield* findQueued(promptId)
        if (Option.isSome(queued)) {
          return queued.value.entry
        }
        const finished = yield* getHistoryEntry(promptId)
        if (Option.isSome(finished)) {
          return { promptId, number: finished.value.number }
        }
        return yield* post(body).pipe(Effect.catchTag("HttpClientError", (error) => Effect.fail(requestError(error))))
      })
      return yield* post(body).pipe(
        Effect.catchTag("HttpClientError", (error) =>
          isOutcomeUnknown(error) ? retry : Effect.fail(requestError(error))
        )
      )
    })

    // ---------------------------------------------------------------------
    // Following a prompt
    // ---------------------------------------------------------------------

    const fromHistory = (promptId: string) =>
      Effect.map(getHistoryEntry(promptId), (entry) =>
        Option.match(entry, { onNone: () => none, onSome: (e) => [finish(e)] })
      )

    // What one server event means for one prompt. `latest` is false when
    // newer events are already buffered behind this one.
    const step = (
      prompt: Followed,
      event: ServerEvent,
      latest: boolean
    ): Effect.Effect<ReadonlyArray<Step>, ComfyRequestError> => {
      const { promptId, previews } = prompt
      const emit = (e: Step) => Effect.succeed([e])
      const skip = Effect.succeed(none)
      const ours = (id: string | undefined) => id === promptId
      return ServerEvent.match(event, {
        // The socket reconnected, so events sent while it was down are lost
        // and the prompt may have finished. Only the latest such event is
        // checked: a stale one would read a history newer than the events
        // buffered after it, and skip them.
        Connected: () => (latest ? fromHistory(promptId) : skip),
        // The queue changed. A prompt another client queued sends this
        // connection no events, so its end shows only in the history. A
        // prompt this connection queued ends with `executing` instead.
        Status: () => (latest && !prompt.own ? fromHistory(promptId) : skip),
        ExecutionStart: (e) => (ours(e.promptId) ? emit(RunEvent.cases.Started.make({ promptId })) : skip),
        ExecutionCached: (e) =>
          ours(e.promptId) && e.nodes.length > 0
            ? emit(RunEvent.cases.Cached.make({ promptId, nodes: e.nodes }))
            : skip,
        Executing: (e) => {
          if (!ours(e.promptId)) {
            return skip
          }
          // `node: null` comes after ComfyUI wrote the history.
          return e.node === null
            ? fromHistory(promptId)
            : emit(RunEvent.cases.Executing.make({ promptId, node: e.node }))
        },
        Progress: (e) =>
          ours(e.promptId)
            ? emit(RunEvent.cases.Progress.make({ promptId, node: e.node, value: e.value, max: e.max }))
            : skip,
        Preview: (e) =>
          previews && ours(e.promptId) && e.node !== undefined
            ? emit(RunEvent.cases.Preview.make({ promptId, node: e.node, format: e.format, image: e.image }))
            : skip,
        Executed: (e) =>
          ours(e.promptId) && e.output !== null
            ? emit(RunEvent.cases.Executed.make({ promptId, node: e.node, output: e.output }))
            : skip,
        ExecutionSuccess: () => skip,
        ExecutionError: (e) =>
          ours(e.promptId) && !e.blocked
            ? emit(
                new RunFailed({
                  promptId,
                  nodeId: e.nodeId,
                  nodeType: e.nodeType,
                  exceptionType: e.exceptionType,
                  message: e.message
                })
              )
            : skip,
        ExecutionInterrupted: (e) =>
          ours(e.promptId) ? emit(new RunInterrupted({ promptId, nodeId: e.nodeId })) : skip
      })
    }

    // A subscription stream pulls everything buffered as one chunk, so each
    // step knows whether newer events are waiting.
    const follow = (
      subscription: PubSub.Subscription<ServerEvent>,
      prompt: Followed
    ): Stream.Stream<RunEvent, ComfyRequestError | RunFailed | RunInterrupted> =>
      Stream.fromSubscription(subscription).pipe(
        Stream.chunks,
        Stream.mapEffect((batch) =>
          Effect.map(
            Effect.forEach(batch, (event, i) => step(prompt, event, i === batch.length - 1)),
            Array.flatten
          )
        ),
        Stream.flattenIterable,
        Stream.takeUntil(isLast),
        Stream.mapEffect(toEffect)
      )

    const run = (payload: Queueing & { readonly previews?: boolean | undefined }) =>
      Stream.unwrap(
        Effect.gen(function* () {
          // Subscribe before queueing, so no event is missed, and drop what
          // came before: the queue and history read after it are newer.
          const subscription = yield* connection.events
          yield* drain(subscription)
          const queued = yield* queuePrompt(payload)
          return Stream.concat(
            Stream.make(RunEvent.cases.Queued.make(queued)),
            follow(subscription, { promptId: queued.promptId, previews: payload.previews ?? false, own: true })
          )
        })
      )

    const watchPrompt = (payload: { readonly promptId: string; readonly previews?: boolean | undefined }) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const { promptId } = payload
          const subscription = yield* connection.events
          yield* drain(subscription)
          // Queue first, then history: ComfyUI moves a prompt from one to the other atomically.
          const queued = yield* findQueued(promptId)
          if (Option.isSome(queued)) {
            const { entry, own } = queued.value
            return Stream.concat(
              Stream.make(RunEvent.cases.Queued.make(entry)),
              follow(subscription, { promptId, previews: payload.previews ?? false, own })
            )
          }
          const finished = yield* getHistoryEntry(promptId)
          if (Option.isSome(finished)) {
            return Stream.fromEffect(toEffect(finish(finished.value)))
          }
          return yield* new PromptNotFound({ promptId })
        })
      )

    const queueStatus = Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* connection.events
        const changes = Stream.fromSubscription(subscription).pipe(
          Stream.filter((event) => ServerEvent.guards.Status(event) || ServerEvent.guards.Connected(event)),
          Stream.mapEffect(() => getQueue)
        )
        return Stream.concat(Stream.fromEffect(getQueue), changes).pipe(Stream.changesWith(sameQueue))
      })
    )

    // ---------------------------------------------------------------------
    // Files
    // ---------------------------------------------------------------------

    const uploadImage = (upload: {
      readonly image: Uint8Array
      readonly filename: string
      readonly subfolder?: string | undefined
      readonly type?: "input" | "temp" | "output" | undefined
      readonly overwrite?: boolean | undefined
    }) =>
      execute(
        HttpClientRequest.bodyFormDataRecord(HttpClientRequest.post("/upload/image"), {
          image: new File([upload.image.slice()], upload.filename),
          type: upload.type ?? "input",
          subfolder: upload.subfolder,
          overwrite: upload.overwrite === true ? "true" : undefined
        })
      ).pipe(
        Effect.flatMap(decodeJson(RawUploaded)),
        Effect.map((uploaded) =>
          ImageRef.make({ filename: uploaded.name, subfolder: uploaded.subfolder, type: uploaded.type })
        )
      )

    // ---------------------------------------------------------------------
    // Templates
    // ---------------------------------------------------------------------

    // A class the server does not have is absent, not an error: the template
    // check reports it with the rest. Failures are not kept.
    const specCache = yield* Cache.makeWith(
      (classType: string) =>
        Effect.map(
          getJson(`/object_info/${encodeURIComponent(classType)}`, Schema.Record(Schema.String, NodeDefinition)),
          (definitions) =>
            Option.map(Option.fromUndefinedOr(definitions[classType]), (definition) =>
              NodeSpec.fromDefinition(classType, definition)
            )
        ),
      {
        capacity: SPEC_CAPACITY,
        timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero)
      }
    )
    const cachedAt = yield* Ref.make(0)

    const specsFor = Effect.fnUntraced(function* (classTypes: ReadonlyArray<string>) {
      // A reconnect may mean a restarted server with other nodes or models.
      const connects = yield* connection.connects
      if ((yield* Ref.getAndSet(cachedAt, connects)) !== connects) {
        yield* Cache.invalidateAll(specCache)
      }
      const found = yield* Effect.forEach(
        classTypes,
        (classType) =>
          Effect.map(
            Cache.get(specCache, classType),
            Option.map((spec) => [classType, spec] as const)
          ),
        { concurrency: SPEC_CONCURRENCY }
      )
      return Record.fromEntries(Array.getSomes(found))
    })

    // ---------------------------------------------------------------------
    // Saved workflows and the template gallery
    // ---------------------------------------------------------------------

    const listWorkflows = getJson("/v2/userdata", Schema.Array(RawUserFile), { path: "workflows" }).pipe(
      Effect.map(Array.filterMap(toWorkflowEntry)),
      // ComfyUI answers 404 while the user has no workflows folder.
      Effect.catchIf(isNotFound, () => Effect.succeed([]))
    )

    const readWorkflow = <S extends Schema.Codec<unknown, unknown>>(path: string, schema: S) =>
      execute(HttpClientRequest.get(userFile(`${WORKFLOWS}${path}`))).pipe(
        Effect.flatMap(decodeJson(schema)),
        Effect.catchIf(isNotFound, () => Effect.fail(new WorkflowNotFound({ path })))
      )

    const saveWorkflow = (payload: {
      readonly path: string
      readonly workflow: EditorWorkflow.EditorWorkflow
      readonly overwrite?: boolean | undefined
    }) =>
      execute(
        HttpClientRequest.bodyJsonUnsafe(
          HttpClientRequest.post(userFile(`${WORKFLOWS}${payload.path}`), {
            urlParams: writeParams(payload.overwrite)
          }),
          payload.workflow
        )
      ).pipe(
        Effect.flatMap(decodeJson(RawFileInfo)),
        Effect.map(savedEntry(payload.path)),
        Effect.catchTag("ComfyRequestError", errorByStatus({ 409: () => new WorkflowExists({ path: payload.path }) }))
      )

    const moveWorkflow = (payload: {
      readonly from: string
      readonly to: string
      readonly overwrite?: boolean | undefined
    }) =>
      execute(
        HttpClientRequest.post(
          `${userFile(`${WORKFLOWS}${payload.from}`)}/move/${encodeURIComponent(`${WORKFLOWS}${payload.to}`)}`,
          { urlParams: writeParams(payload.overwrite) }
        )
      ).pipe(
        Effect.flatMap(decodeJson(RawFileInfo)),
        Effect.map(savedEntry(payload.to)),
        Effect.catchTag(
          "ComfyRequestError",
          errorByStatus<WorkflowNotFound | WorkflowExists>({
            404: () => new WorkflowNotFound({ path: payload.from }),
            409: () => new WorkflowExists({ path: payload.to })
          })
        )
      )

    const deleteWorkflow = (path: string) =>
      execute(HttpClientRequest.delete(userFile(`${WORKFLOWS}${path}`))).pipe(
        Effect.asVoid,
        Effect.catchTag("ComfyRequestError", errorByStatus({ 404: () => new WorkflowNotFound({ path }) }))
      )

    const readGallery = (name: string, module: string | undefined) =>
      getJson(
        module === undefined
          ? `/templates/${encodeURIComponent(name)}.json`
          : `/api/workflow_templates/${encodeURIComponent(module)}/${encodeURIComponent(name)}.json`,
        Workflow
      ).pipe(
        Effect.catchIf(isNotFound, () =>
          Effect.fail(
            new ComfyRequestError({
              message: `ComfyUI's template gallery has no workflow named "${name}"${module === undefined ? "" : ` from ${module}`}`,
              status: 404
            })
          )
        )
      )

    const listTemplates = Effect.all(
      [
        // Servers without the templates package have no index.
        Effect.catchIf(getJson("/templates/index.json", RawGalleryIndex), isNotFound, () => Effect.succeed([])),
        Effect.catchIf(getJson("/api/workflow_templates", RawCustomTemplates), isNotFound, () => Effect.succeed({}))
      ],
      { concurrency: 2 }
    ).pipe(Effect.map(([index, custom]) => toGalleryEntries(index, custom)))

    // ---------------------------------------------------------------------
    // Templates
    // ---------------------------------------------------------------------

    // Handlers for editor-only nodes, as provided when the layer was built.
    const virtualNodes = yield* EditorWorkflow.VirtualNodes

    const fetchSource = TemplateSource.match({
      Inline: ({ workflow }) => Effect.succeed(workflow),
      Saved: ({ path }) => readWorkflow(path, Workflow),
      Gallery: ({ module, name }) => readGallery(name, module)
    })

    // A workflow in the editor's format is converted, and carries its own
    // settings, used when the call gives none.
    const loadTemplate = Effect.fnUntraced(function* (
      source: TemplateSource,
      settings: Template.Settings | undefined
    ): Effect.fn.Return<
      Template.Template,
      Template.TemplateInvalid | EditorWorkflow.ConversionFailed | WorkflowNotFound | ComfyRequestError
    > {
      const workflow = yield* fetchSource(source)
      if (!EditorWorkflow.isEditorFormat(workflow)) {
        return yield* Template.make(workflow, yield* specsFor(Template.classTypes(workflow)), settings)
      }
      const editor = yield* EditorWorkflow.decode(workflow)
      const specs = yield* specsFor(EditorWorkflow.classTypes(editor))
      const converted = yield* EditorWorkflow.toApi(editor, specs).pipe(
        Effect.provideService(EditorWorkflow.VirtualNodes, virtualNodes)
      )
      const own = settings === undefined ? Option.getOrUndefined(yield* EditorWorkflow.settings(editor)) : settings
      return yield* Template.make(converted, specs, own)
    })

    const runTemplate = (payload: {
      readonly source: TemplateSource
      readonly settings?: Template.Settings | undefined
      readonly params?: Readonly<Record<string, unknown>> | undefined
      readonly uploads?: Readonly<Record<string, typeof Upload.Type>> | undefined
      readonly randomizeSeeds?: boolean | undefined
      readonly outputs?: ReadonlyArray<string> | undefined
      readonly front?: boolean | undefined
      readonly promptId?: string | undefined
      readonly previews?: boolean | undefined
    }) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const template = yield* loadTemplate(payload.source, payload.settings)
          const params = payload.params ?? {}
          const uploads = payload.uploads ?? {}
          const outputs =
            payload.outputs === undefined ? undefined : yield* Template.outputNodes(template, payload.outputs)
          // Check every value before any file reaches the server, with the
          // given file names standing in for the names the server will choose.
          yield* Template.apply(template, params, {
            uploaded: Record.map(uploads, (upload) => upload.filename)
          })
          const uploaded = yield* Effect.forEach(
            Record.toEntries(uploads),
            ([name, upload]) =>
              Effect.map(
                uploadImage({ image: upload.bytes, filename: upload.filename }),
                (ref) => [name, uploadedName(ref)] as const
              ),
            { concurrency: SPEC_CONCURRENCY }
          )
          const workflow = yield* Template.apply(template, params, {
            randomizeSeeds: payload.randomizeSeeds,
            uploaded: Record.fromEntries(uploaded)
          })
          return run({
            workflow,
            front: payload.front,
            promptId: payload.promptId,
            previews: payload.previews,
            outputs
          })
        })
      )

    // ---------------------------------------------------------------------
    // One-shot procedures
    // ---------------------------------------------------------------------

    return ComfyRpcs.of({
      GetSystemStats: () => getJson("/system_stats", SystemStats),
      GetObjectInfo: ({ nodeClass }) =>
        getJson(
          nodeClass === undefined ? "/object_info" : `/object_info/${encodeURIComponent(nodeClass)}`,
          Schema.Record(Schema.String, NodeDefinition)
        ),
      ListModelFolders: () => getJson("/models", Schema.Array(Schema.String)),
      ListModels: ({ folder }) =>
        getJson(`/models/${encodeURIComponent(folder)}`, Schema.Array(Schema.String)).pipe(
          Effect.catchIf(
            (error) => error.status === 404,
            () =>
              Effect.fail(
                new ComfyRequestError({ message: `ComfyUI has no model folder named "${folder}"`, status: 404 })
              )
          )
        ),
      ListEmbeddings: () => getJson("/embeddings", Schema.Array(Schema.String)),
      QueuePrompt: queuePrompt,
      GetQueue: () => getQueue,
      CancelQueued: ({ promptIds }) => postJson("/queue", { delete: promptIds }),
      ClearQueue: () => postJson("/queue", { clear: true }),
      Interrupt: ({ promptId }) => postJson("/interrupt", promptId === undefined ? {} : { prompt_id: promptId }),
      FreeMemory: ({ unloadModels, freeMemory }) =>
        postJson("/free", { unload_models: unloadModels ?? true, free_memory: freeMemory ?? true }),
      GetHistory: ({ promptId, maxItems }) =>
        getJson(
          promptId === undefined ? "/history" : `/history/${encodeURIComponent(promptId)}`,
          RawHistory,
          maxItems === undefined ? undefined : { max_items: `${maxItems}` }
        ).pipe(
          Effect.map((history) =>
            Array.sort(
              Array.map(Record.toEntries(history), ([id, raw]) => toHistoryEntry(id, raw)),
              byQueueOrder
            )
          )
        ),
      DeleteHistory: ({ promptIds }) => postJson("/history", { delete: promptIds }),
      ClearHistory: () => postJson("/history", { clear: true }),
      GetImage: (ref) =>
        execute(HttpClientRequest.get("/view", { urlParams: ref })).pipe(
          Effect.flatMap((response) => Effect.mapError(response.arrayBuffer, requestError)),
          Effect.map((buffer) => new Uint8Array(buffer))
        ),
      UploadImage: uploadImage,
      Run: run,
      WatchPrompt: watchPrompt,
      QueueStatus: () => queueStatus,
      DescribeTemplate: ({ settings, source }) => Effect.map(loadTemplate(source, settings), Template.describe),
      RunTemplate: runTemplate,
      ListWorkflows: () => listWorkflows,
      GetWorkflow: ({ path }) => readWorkflow(path, EditorWorkflow.EditorWorkflow),
      SaveWorkflow: saveWorkflow,
      MoveWorkflow: moveWorkflow,
      DeleteWorkflow: ({ path }) => deleteWorkflow(path),
      ListTemplates: () => listTemplates
    })
  })
)
