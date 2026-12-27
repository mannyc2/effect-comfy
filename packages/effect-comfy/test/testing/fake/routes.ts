/** The fake's routes and WebSockets, as a program without the library calls them, and what they say of its prompts. */
import { Array, Effect, Predicate, Queue, Record, Schema, Stream, String } from "effect"
import { HttpClientRequest, type UrlParams } from "effect/http"
import { Socket } from "effect/socket"
import { ComfyClient, ComfyConnection, ComfyError, ComfySchema } from "../../../src/index.ts"
import type { ApiWorkflow } from "../../../src/workflow/index.ts"

export const send = (request: HttpClientRequest.HttpClientRequest) =>
  Effect.flatMap(ComfyConnection.ComfyConnection, ({ http }) => http.execute(request))

export type Answer = readonly [status: number, body: unknown]

/** What a request is answered: its status, and its body, read as JSON when it says it is. */
export const ask = (request: HttpClientRequest.HttpClientRequest) =>
  Effect.flatMap(send(request), (response) =>
    Effect.map(
      String.startsWith(response.headers["content-type"] ?? "", "application/json") ? response.json : response.text,
      (body): Answer => [response.status, body]
    )
  )

export const get = (path: string, query: UrlParams.Input = {}) =>
  HttpClientRequest.setUrlParams(HttpClientRequest.get(path), query)

export const post = (path: string, body: unknown) =>
  HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post(path), body)

export const statusOf = (request: HttpClientRequest.HttpClientRequest) =>
  Effect.map(send(request), ({ status }) => status)

/** aiohttp's answer to a request on which ComfyUI's Python raises. */
export const serverError: Answer = [500, "500 Internal Server Error\n\nServer got itself in trouble"]

/** Queues a workflow through the library's client: its prompt's id. */
export const queue = (workflow: ApiWorkflow.ApiWorkflow) =>
  Effect.gen(function* () {
    const comfy = yield* ComfyClient.ComfyClient
    const promptId = yield* ComfySchema.randomPromptId
    yield* comfy("QueuePrompt", { workflow, promptId })
    return promptId
  })

/** Queues a workflow, and waits until its prompt runs. */
export const running = (workflow: ApiWorkflow.ApiWorkflow) =>
  Effect.tap(queue(workflow), (promptId) =>
    Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
      Stream.runHead(
        Stream.filter(comfy("QueueStatus"), (status) =>
          Array.some(status.running, (each) => each.promptId === promptId)
        )
      )
    )
  )

/** Waits for a prompt to end, and tells how it did. */
export const ending = (promptId: string) =>
  Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
    Effect.match(Stream.runDrain(comfy("WatchPrompt", { promptId: ComfySchema.PromptId.make(promptId) })), {
      onSuccess: () => "succeeded",
      onFailure: (error) => (Schema.is(ComfyError.RunInterrupted)(error) ? "interrupted" : "failed")
    })
  )

/** The ids of the prompts that `GET /history` gives for a query, in its order. */
export const historyIds = (query: UrlParams.Input = {}) =>
  Effect.flatMap(ask(get("/history", query)), ([, body]) =>
    Effect.map(Schema.decodeUnknownEffect(Schema.Record(Schema.String, Schema.Unknown))(body), (entries) =>
      Record.keys(entries)
    )
  )

/** A prompt as `/queue` and `/history` list it, `extra_data` and the output nodes that run last. */
export const QueueItem = Schema.Tuple([
  Schema.Finite,
  Schema.String,
  Schema.Unknown,
  Schema.Record(Schema.String, Schema.Unknown),
  Schema.Array(Schema.String)
])

const decodeQueue = Schema.decodeUnknownEffect(Schema.Struct({ queue_pending: Schema.Array(QueueItem) }))

/** The prompts that wait, in the order `GET /queue` lists them. */
export const pending = Effect.flatMap(ask(get("/queue")), ([, body]) =>
  Effect.map(decodeQueue(body), (listed) => listed.queue_pending)
)

const Message = Schema.Struct({ type: Schema.String, data: Schema.Record(Schema.String, Schema.Unknown) })
const decodeMessage = Schema.decodeEffect(Schema.fromJsonString(Message))

/** The JSON messages of a WebSocket opened with this query, which stays open until the scope closes. */
export const connect = (query: string) =>
  Effect.gen(function* () {
    const { baseUrl } = yield* ComfyConnection.ComfyConnection
    const url = new URL(`/ws${query}`, baseUrl)
    url.protocol = "ws:"
    const socket = yield* Socket.makeWebSocket(url.href)
    const { pull } = yield* socket.reader
    return yield* Stream.flattenIterable(Stream.fromEffectRepeat(pull)).pipe(
      Stream.filter((message) => Predicate.isString(message)),
      Stream.mapEffect((text) => decodeMessage(text)),
      Stream.toQueue({ capacity: "unbounded" })
    )
  })

/** A WebSocket the fake has greeted: its messages after that. */
export const greeted = (query: string) => Effect.tap(connect(query), (messages) => Queue.take(messages))

/** The messages a WebSocket has, or will have, up to the first of this type. */
export const heardUntil = <E>(messages: Queue.Dequeue<typeof Message.Type, E>, type: string) =>
  Stream.runCollect(Stream.takeUntil(Stream.fromQueue(messages), (message) => message.type === type))
