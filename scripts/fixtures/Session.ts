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
  HashSet,
  Layer,
  Option,
  Order,
  Predicate,
  Queue,
  Record,
  Ref,
  Schema,
  Stream,
  String
} from "effect"
import { Headers, HttpClient, HttpClientRequest } from "effect/http"
import { Socket } from "effect/socket"
import { Body, type Exchange, Frame, type Transcript } from "../../packages/effect-comfy/test/recorded/Recording.ts"
import { Stack } from "./Stack.ts"

export class SessionError extends Schema.TaggedError<SessionError, { readonly brand: unique symbol }>()(
  "SessionError",
  { step: Schema.String, message: Schema.String }
) {}

/** A file field in a multipart form request. */
export interface FormFile {
  readonly name: string
  readonly bytes: Uint8Array
  readonly contentType?: string
}

/** A request to make, and keep. */
export interface Request {
  readonly method: "GET" | "HEAD" | "POST" | "PUT" | "DELETE"
  readonly url: string
  readonly json?: unknown
  /** A multipart form, for `/upload/image`, `/upload/mask`, and `/api/assets`. */
  readonly form?: Readonly<Record<string, string | FormFile>>
}

/** Sends a request during a scenario and keeps the exchange under `name`. */
export type Exchanging = (name: string, request: Request) => Effect.Effect<Exchange, SessionError>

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
    readonly transcript: (
      clientId: string,
      scenario: (messages: Messages, exchange: Exchanging) => Effect.Effect<void, SessionError>
    ) => Effect.Effect<Pick<Transcript, "frames" | "exchanges">, SessionError>
  }
>()("scripts/fixtures/Session") {}

/** What ComfyUI's editor sends first, so previews come with their metadata. */
export const featureFlags = '{"type":"feature_flags","data":{"supports_preview_metadata":true}}'

const Json = Schema.fromJsonString(Schema.Unknown)
const decodeJson = Schema.decodeEffect(Json)
const decodeJsonOption = Schema.decodeOption(Json)
const decodeFrame = Schema.decodeUnknownEffect(Frame)

// How long one step of a scenario may wait for ComfyUI.
const stepTimeout = Duration.minutes(2)

/**
 * The values fixed so two recordings write the same files: a number under a
 * key that names a time keeps its unit (seconds or milliseconds since 1970,
 * or a duration) but not its value.
 */
export const normalization = (options: { readonly editor: boolean }): ReadonlyArray<string> => [
  "Numbers under keys ending in time, timestamp, created or modified are fixed: 1764000000 for seconds since 1970, 1764000000000 for milliseconds, 1 for a duration (a fraction keeps .5).",
  "Node ids under current_outputs and executed are sorted: ComfyUI lists them from a set.",
  "Memory sizes in system_stats.json are fixed: 32 GiB total, 16 GiB free.",
  "server_boot_id, which ComfyUI draws each time it starts, is all zeros.",
  ...(options.editor
    ? [
        "In the editor's conversions, inputs of type LOAD_3D hold a marker: the editor fills them from its live 3D viewer when it queues, so they depend on how far the viewer got."
      ]
    : []),
  "Transcripts are kept as read, so the number and order of progress and status messages can differ between recordings; --check compares the message types and their keys."
]

// Keys whose arrays of node ids ComfyUI builds from a set, in no fixed order.
const setKeys = HashSet.make("current_outputs", "executed")

const isTimeKey = (key: string) => /(^|_)(time|timestamp|created|modified)$/.test(key)

const fixedTime = (n: number): number => {
  const fraction = Number.isInteger(n) ? 0 : 0.5
  return n > 1e11 ? 1_764_000_000_000 + fraction : n > 1e8 ? 1_764_000_000 + fraction : 1 + fraction
}

/** `value`, with every time fixed. */
export const normalize = (value: unknown, key = ""): unknown => {
  if (key === "server_boot_id") {
    return String.repeat("0", 32)
  }
  if (Predicate.isNumber(value) && isTimeKey(key)) {
    return fixedTime(value)
  }
  if (Array.isArray(value)) {
    const items = Array.map(value, (item) => normalize(item))
    return HashSet.has(setKeys, key) && Array.every(items, (item) => Predicate.isString(item))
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
  if (Predicate.isNumber(value)) {
    return Option.getOrElse(Record.get(memoryKeys, key), () => value)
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
const binaryFrame = (bytes: Uint8Array): Frame => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const event = bytes.length >= 4 ? view.getUint32(0) : -1
  if (event !== 4 || bytes.length < 8) {
    return { binary: { event, bytes: bytes.length } }
  }
  const text = new TextDecoder().decode(bytes.subarray(8, 8 + view.getUint32(4)))
  const metadata = Option.getOrElse(decodeJsonOption(text), () => text)
  return { binary: { event, bytes: bytes.length, metadata: normalize(metadata) } }
}

const textFrame = (text: string) =>
  decodeJson(text).pipe(
    Effect.flatMap((json) => decodeFrame(normalize(json))),
    Effect.mapError((error) => failed("decode a WebSocket message", error))
  )

// An answer's body as it is kept: JSON parsed and normalized, text as text,
// anything else by its size.
const keptBody = (bytes: Uint8Array, contentType: Option.Option<string>): Body => {
  if (bytes.length === 0) {
    return Body.cases.Empty.make({})
  }
  const text = new TextDecoder().decode(bytes)
  const isType = (prefix: string) => Option.exists(contentType, (type) => String.startsWith(type, prefix))
  if (isType("application/json")) {
    return Option.match(decodeJsonOption(text), {
      onNone: () => Body.cases.Text.make({ value: text }),
      onSome: (value) => Body.cases.Json.make({ value: normalize(value) })
    })
  }
  if (isType("text/")) {
    return Body.cases.Text.make({ value: text })
  }
  return Body.cases.Bytes.make({ size: bytes.length })
}

// A request's body as it is kept: a form by its fields, a file by its name
// and size.
const sentBody = (request: Request): Option.Option<Body> => {
  if (request.json !== undefined) {
    return Option.some(Body.cases.Json.make({ value: request.json }))
  }
  if (request.form !== undefined) {
    const fields = Record.map(request.form, (field) =>
      Predicate.isString(field)
        ? field
        : field.contentType === undefined
          ? { file: field.name, bytes: field.bytes.length }
          : { file: field.name, bytes: field.bytes.length, contentType: field.contentType }
    )
    return Option.some(Body.cases.Json.make({ value: fields }))
  }
  return Option.none()
}

const build = (request: Request) => {
  const plain = HttpClientRequest.make(request.method)(request.url)
  if (request.json !== undefined) {
    return HttpClientRequest.bodyJson(plain, request.json)
  }
  if (request.form !== undefined) {
    const fields = Record.map(request.form, (field) =>
      Predicate.isString(field)
        ? field
        : new File(
            [field.bytes.slice()],
            field.name,
            field.contentType === undefined ? {} : { type: field.contentType }
          )
    )
    return Effect.succeed(HttpClientRequest.bodyFormDataRecord(plain, fields))
  }
  return Effect.succeed(plain)
}

// Whether a text message is the status ComfyUI sends each new connection.
const isStatus = Schema.is(Schema.Struct({ type: Schema.Literal("status") }))

export const layer: Layer.Layer<Session, never, Stack | HttpClient.HttpClient | Socket.WebSocketConstructor> =
  Layer.effect(
    Session,
    Effect.gen(function* () {
      const stack = yield* Stack
      const constructor = yield* Socket.WebSocketConstructor
      const base = String.replace(stack.comfyui.href, /\/+$/, "")
      const http = HttpClient.mapRequest(yield* HttpClient.HttpClient, (request) =>
        HttpClientRequest.prependUrl(request, base)
      )

      const exchange = Effect.fn("Session.exchange")(function* (name: string, request: Request) {
        const response = yield* build(request).pipe(
          Effect.flatMap((built) => http.execute(built)),
          Effect.mapError((error) => failed(`${request.method} ${request.url}`, error))
        )
        const bytes = new Uint8Array(
          yield* Effect.mapError(response.arrayBuffer, (error) => failed(request.url, error))
        )
        const contentType = Headers.get(response.headers, "content-type")
        const body = keptBody(bytes, contentType)
        const kept: Exchange = {
          name,
          request: Option.match(sentBody(request), {
            onNone: () => ({ method: request.method, url: request.url }),
            onSome: (sent) => ({ method: request.method, url: request.url, body: sent })
          }),
          response: Option.match(contentType, {
            onNone: () => ({ status: response.status, body }),
            onSome: (type) => ({ status: response.status, contentType: String.split(type, ";")[0], body })
          })
        }
        yield* Effect.logInfo(`${name}: ${request.method} ${request.url} -> ${response.status}`)
        return { exchange: kept, bytes }
      })

      const transcript = Effect.fn("Session.transcript")(function* (
        clientId: string,
        scenario: (messages: Messages, exchange: Exchanging) => Effect.Effect<void, SessionError>
      ) {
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

        const incoming = yield* Stream.fromPull(Effect.succeed(reader.pull)).pipe(
          Stream.mapError((error) => failed("read the WebSocket", error)),
          Stream.mapEffect((raw) => (Predicate.isString(raw) ? textFrame(raw) : Effect.succeed(binaryFrame(raw)))),
          Stream.toQueue({ capacity: "unbounded" })
        )

        const frames = yield* Ref.make<ReadonlyArray<Frame>>([])
        const exchanges = yield* Ref.make<ReadonlyArray<Exchange>>([])
        const until = (description: string, predicate: (frame: Frame) => boolean) =>
          Queue.take(incoming).pipe(
            Effect.tap((frame) => Ref.update(frames, (all) => Array.append(all, frame))),
            Effect.repeat({ until: (frame) => predicate(frame) }),
            Effect.catchTag("Done", () =>
              Effect.fail(new SessionError({ step: description, message: "the WebSocket closed" }))
            ),
            Effect.timeoutOrElse({
              duration: stepTimeout,
              orElse: () => Effect.fail(new SessionError({ step: description, message: "timed out" }))
            })
          )
        const keep: Exchanging = (name, request) =>
          exchange(name, request).pipe(
            Effect.map((made) => made.exchange),
            Effect.tap((made) => Ref.update(exchanges, (all) => Array.append(all, made)))
          )

        // Every connection starts with a status message for this client.
        yield* until("the first status", (frame) => isStatus(frame))
        yield* scenario({ until }, (name, request) => keep(name, request))
        return { frames: yield* Ref.get(frames), exchanges: yield* Ref.get(exchanges) }
      }, Effect.scoped)

      return Session.of({ exchange, transcript })
    })
  )

/** Whether `frame` is a text message of `type` about `promptId`. */
export const isAbout = (type: string, promptId: string): ((frame: Frame) => boolean) =>
  Schema.is(Schema.Struct({ type: Schema.Literal(type), data: Schema.Struct({ prompt_id: Schema.Literal(promptId) }) }))

/** Whether `frame` is the `executing` message that ends prompt `promptId`. */
export const ends = (promptId: string): ((frame: Frame) => boolean) =>
  Schema.is(
    Schema.Struct({
      type: Schema.Literal("executing"),
      data: Schema.Struct({ prompt_id: Schema.Literal(promptId), node: Schema.Null })
    })
  )
