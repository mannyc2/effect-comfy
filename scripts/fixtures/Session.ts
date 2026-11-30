/**
 * The recorder's own client for ComfyUI: every request it makes is kept as
 * an `Exchange`, and every WebSocket message it reads as a `Frame`, with the
 * values that change from one run to the next (times, free memory) fixed.
 *
 * It does not use the library: the point is to record what ComfyUI does,
 * not what the library expects it to do.
 */
import {
  Array,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Order,
  Predicate,
  Queue,
  Record,
  Ref,
  Schema,
  String
} from "effect"
import { HttpBody, HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http"
import { Socket } from "effect/socket"
import { Body, type Exchange, Frame, type Transcript } from "../../packages/effect-comfy/test/recorded/Recording.ts"
import { Stack } from "./Stack.ts"

export class SessionError extends Schema.TaggedError<SessionError, { readonly brand: unique symbol }>()(
  "SessionError",
  { step: Schema.String, message: Schema.String }
) {}

/** A request to make, and keep. */
export interface Request {
  readonly method: "GET" | "POST" | "DELETE"
  readonly url: string
  readonly json?: unknown
  /** A multipart form, for `/upload/image`. */
  readonly form?: Readonly<Record<string, string | { readonly name: string; readonly bytes: Uint8Array }>>
}

/** What the scenario has read so far, and how to read more. */
export interface Messages {
  /** Reads messages, keeping each, until one matches; that one is returned. */
  readonly until: (description: string, predicate: (frame: Frame) => boolean) => Effect.Effect<Frame, SessionError>
}

export class Session extends Context.Service<
  Session,
  {
    /** Sends `request` and keeps the exchange under `name`, with the raw body. */
    readonly exchange: (
      name: string,
      request: Request
    ) => Effect.Effect<{ readonly exchange: Exchange; readonly bytes: Uint8Array }, SessionError>
    /**
     * Opens a WebSocket as `clientId` and runs `scenario` with it; the
     * transcript has the messages the scenario read, in order, and the
     * requests it made.
     */
    readonly transcript: <E>(
      clientId: string,
      scenario: (
        messages: Messages,
        exchange: (name: string, request: Request) => Effect.Effect<Exchange, SessionError>
      ) => Effect.Effect<void, E>
    ) => Effect.Effect<Pick<Transcript, "frames" | "exchanges">, SessionError | E>
  }
>()("scripts/fixtures/Session") {}

/** What ComfyUI's editor sends first, so previews come with their metadata. */
export const featureFlags = '{"type":"feature_flags","data":{"supports_preview_metadata":true}}'

const Json = Schema.fromJsonString(Schema.Unknown)
const decodeJson = Schema.decodeEffect(Json)
const encodeJson = Schema.encodeEffect(Json)
const decodeFrame = Schema.decodeUnknownEffect(Frame)

// How long one step of a scenario may wait for ComfyUI.
const stepTimeout = Duration.minutes(2)

/**
 * The values fixed so two recordings write the same files: a number under a
 * key that names a time keeps its unit (seconds or milliseconds since 1970,
 * or a duration) but not its value.
 */
export const normalization = [
  "Numbers under keys ending in time, timestamp, created or modified are fixed: 1764000000 for seconds since 1970, 1764000000000 for milliseconds, 1 for a duration (a fraction keeps .5).",
  "Node ids under current_outputs and executed are sorted: ComfyUI lists them from a set.",
  "Memory sizes in system_stats.json are fixed: 32 GiB total, 16 GiB free.",
  "In the editor's conversions, inputs of type LOAD_3D hold a marker: the editor fills them from its live 3D viewer when it queues, so they depend on how far the viewer got.",
  "Transcripts are kept as read, so the number and order of progress and status messages can differ between recordings; --check compares the message types and their keys."
]

// Keys whose arrays of node ids ComfyUI builds from a set, in no fixed order.
const setKeys: ReadonlySet<string> = new Set(["current_outputs", "executed"])

const isTimeKey = (key: string) => /(^|_)(time|timestamp|created|modified)$/.test(key)

const fixedTime = (n: number): number => {
  const fraction = Number.isInteger(n) ? 0 : 0.5
  return n > 1e11 ? 1_764_000_000_000 + fraction : n > 1e8 ? 1_764_000_000 + fraction : 1 + fraction
}

/** `value`, with every time fixed. */
export const normalize = (value: unknown, key = ""): unknown => {
  if (Predicate.isNumber(value) && isTimeKey(key)) {
    return fixedTime(value)
  }
  if (Array.isArray(value)) {
    const items = Array.map(value, (item) => normalize(item))
    return setKeys.has(key) && Array.every(items, (item) => Predicate.isString(item))
      ? Array.sort(items, Order.String)
      : items
  }
  if (Predicate.isObject(value)) {
    return Record.map(value, (item, name) => normalize(item, name))
  }
  return value
}

const memoryKeys: Readonly<Record<string, number>> = {
  ram_total: 34_359_738_368,
  ram_free: 17_179_869_184,
  vram_total: 34_359_738_368,
  vram_free: 17_179_869_184,
  torch_vram_total: 0,
  torch_vram_free: 0
}

/** `GET /system_stats`, with its memory sizes fixed. */
export const normalizeStats = (value: unknown, key = ""): unknown => {
  const fixed = memoryKeys[key]
  if (Predicate.isNumber(value) && fixed !== undefined) {
    return fixed
  }
  if (Array.isArray(value)) {
    return Array.map(value, (item) => normalizeStats(item))
  }
  if (Predicate.isObject(value)) {
    return Record.map(value, (item, name) => normalizeStats(item, name))
  }
  return value
}

const failed = (step: string, error: { readonly message: string }) => new SessionError({ step, message: error.message })

// A binary message: u32 event, then for a preview with metadata (4) a u32
// length and that much JSON, then the image.
const binaryFrame = Effect.fnUntraced(function* (bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const event = bytes.length >= 4 ? view.getUint32(0) : -1
  if (event !== 4 || bytes.length < 8) {
    const frame: Frame = { binary: { event, bytes: bytes.length } }
    return frame
  }
  const length = view.getUint32(4)
  const text = new TextDecoder().decode(bytes.subarray(8, 8 + length))
  const metadata = yield* Effect.orElseSucceed(decodeJson(text), () => text)
  const frame: Frame = { binary: { event, bytes: bytes.length, metadata: normalize(metadata) } }
  return frame
})

const textFrame = (text: string) =>
  decodeJson(text).pipe(
    Effect.flatMap((json) => decodeFrame(normalize(json))),
    Effect.mapError((error) => failed("decode a WebSocket message", error))
  )

const bodyOf = Effect.fnUntraced(function* (response: HttpClientResponse.HttpClientResponse) {
  const bytes = new Uint8Array(yield* response.arrayBuffer)
  const contentType = response.headers["content-type"]
  if (bytes.length === 0) {
    return { body: Body.cases.Empty.make({}), bytes, contentType }
  }
  const text = new TextDecoder().decode(bytes)
  if (contentType !== undefined && String.startsWith("application/json")(contentType)) {
    const json = yield* Effect.option(decodeJson(text))
    return Option.match(json, {
      onNone: () => ({ body: Body.cases.Text.make({ value: text }), bytes, contentType }),
      onSome: (value) => ({ body: Body.cases.Json.make({ value: normalize(value) }), bytes, contentType })
    })
  }
  if (contentType !== undefined && String.startsWith("text/")(contentType)) {
    return { body: Body.cases.Text.make({ value: text }), bytes, contentType }
  }
  return { body: Body.cases.Bytes.make({ size: bytes.length }), bytes, contentType }
})

const requestBody = (request: Request): Effect.Effect<Option.Option<Body>> =>
  request.json !== undefined
    ? Effect.succeedSome(Body.cases.Json.make({ value: request.json }))
    : request.form !== undefined
      ? Effect.succeedSome(
          Body.cases.Json.make({
            value: Record.map(request.form, (field) =>
              Predicate.isString(field) ? field : { file: field.name, bytes: field.bytes.length }
            )
          })
        )
      : Effect.succeedNone

export const layer: Layer.Layer<Session, never, Stack | HttpClient.HttpClient | Socket.WebSocketConstructor> =
  Layer.effect(
    Session,
    Effect.gen(function* () {
      const stack = yield* Stack
      const constructor = yield* Socket.WebSocketConstructor
      const base = String.replace(/\/+$/, "")(stack.comfyui.href)
      const http = HttpClient.mapRequest(yield* HttpClient.HttpClient, HttpClientRequest.prependUrl(base))

      const build = Effect.fnUntraced(function* (request: Request) {
        const plain = HttpClientRequest.make(request.method)(request.url)
        if (request.json !== undefined) {
          const text = yield* Effect.mapError(encodeJson(request.json), (error) => failed(request.url, error))
          return HttpClientRequest.bodyText(plain, text, "application/json")
        }
        if (request.form !== undefined) {
          return HttpClientRequest.setBody(
            plain,
            HttpBody.formDataRecord(
              Record.map(request.form, (field) =>
                Predicate.isString(field) ? field : new File([field.bytes.slice()], field.name)
              )
            )
          )
        }
        return plain
      })

      const exchange = Effect.fnUntraced(function* (name: string, request: Request) {
        const response = yield* Effect.flatMap(build(request), (built) => http.execute(built)).pipe(
          Effect.mapError((error) => failed(`${request.method} ${request.url}`, error))
        )
        const { body, bytes, contentType } = yield* Effect.mapError(bodyOf(response), (error) =>
          failed(request.url, error)
        )
        const sent = yield* requestBody(request)
        const kept: Exchange = {
          name,
          request: Option.match(sent, {
            onNone: () => ({ method: request.method, url: request.url }),
            onSome: (value) => ({ method: request.method, url: request.url, body: value })
          }),
          response: {
            status: response.status,
            ...(contentType === undefined ? {} : { contentType: String.split(contentType, ";")[0] ?? contentType }),
            body
          }
        }
        yield* Effect.logInfo(`${name}: ${request.method} ${request.url} -> ${response.status}`)
        return { exchange: kept, bytes }
      })

      const transcript = <E>(
        clientId: string,
        scenario: (
          messages: Messages,
          exchange: (name: string, request: Request) => Effect.Effect<Exchange, SessionError>
        ) => Effect.Effect<void, E>
      ) =>
        Effect.scoped(
          Effect.gen(function* () {
            const url = new URL(`ws?clientId=${clientId}`, stack.comfyui)
            url.protocol = "ws:"
            const socket = yield* Effect.provideService(
              Socket.makeWebSocket(url.href),
              Socket.WebSocketConstructor,
              constructor
            )
            const writer = yield* socket.writer
            const reader = yield* Effect.mapError(socket.reader, (error) => failed("connect the WebSocket", error))
            yield* Effect.mapError(writer.write(featureFlags), (error) => failed("send feature flags", error))

            const incoming = yield* Queue.unbounded<Frame, SessionError>()
            yield* Effect.forever(
              Effect.flatMap(reader.pull, (chunk) =>
                Effect.forEach(
                  chunk,
                  (raw) =>
                    Effect.flatMap(Predicate.isString(raw) ? textFrame(raw) : binaryFrame(raw), (frame) =>
                      Queue.offer(incoming, frame)
                    ),
                  { discard: true }
                )
              )
            ).pipe(
              Effect.catch((error) => Queue.fail(incoming, failed("read the WebSocket", error))),
              Effect.forkScoped
            )

            const frames = yield* Ref.make<ReadonlyArray<Frame>>([])
            const exchanges = yield* Ref.make<ReadonlyArray<Exchange>>([])
            const until = (description: string, predicate: (frame: Frame) => boolean) =>
              Queue.take(incoming).pipe(
                Effect.tap((frame) => Ref.update(frames, (all) => [...all, frame])),
                Effect.repeat({ until: (frame) => predicate(frame) }),
                Effect.timeoutOrElse({
                  duration: stepTimeout,
                  orElse: () => Effect.fail(new SessionError({ step: description, message: "timed out" }))
                }),
                Effect.mapError((error) =>
                  Predicate.isTagged(error, "SessionError")
                    ? error
                    : new SessionError({ step: description, message: "the WebSocket closed" })
                )
              )
            const keep = (name: string, request: Request) =>
              Effect.tap(
                Effect.map(exchange(name, request), (made) => made.exchange),
                (made) => Ref.update(exchanges, (all) => [...all, made])
              )

            // Every connection starts with a status message for this client.
            yield* until("the first status", (frame) => "type" in frame && frame.type === "status")
            yield* scenario({ until }, (name, request) => keep(name, request))
            return { frames: yield* Ref.get(frames), exchanges: yield* Ref.get(exchanges) }
          })
        )

      return Session.of({ exchange, transcript })
    })
  )

const PromptMessage = Schema.Struct({
  type: Schema.String,
  data: Schema.Struct({
    prompt_id: Schema.optional(Schema.String),
    node: Schema.optional(Schema.NullOr(Schema.String))
  })
})
const decodePromptMessage = Schema.decodeUnknownOption(PromptMessage)

/** Whether `frame` is a text message of `type` about `promptId`. */
export const isAbout = (type: string, promptId: string) => (frame: Frame) =>
  Option.exists(decodePromptMessage(frame), (message) => message.type === type && message.data.prompt_id === promptId)

/** Whether `frame` is the `executing` message that ends prompt `promptId`. */
export const ends = (promptId: string) => (frame: Frame) =>
  Option.exists(
    decodePromptMessage(frame),
    (message) => message.type === "executing" && message.data.prompt_id === promptId && message.data.node === null
  )
