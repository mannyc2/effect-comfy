/**
 * What the suites over a recording share (`Recording.ts`): looking an exchange
 * up, following a transcript, finding the keys the client leaves unread,
 * answering the client as ComfyUI did, and running a recorded prompt on
 * `FakeComfy`.
 */
import { assert } from "@effect/vitest"
import {
  Array,
  Context,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Option,
  Predicate,
  Record,
  Result,
  Schema,
  SchemaIssue,
  Stream,
  String
} from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { Socket } from "effect/socket"
import { decodeFrame } from "../../src/ComfyEvents.ts"
import { PromptId } from "../../src/ComfySchema.ts"
import { ComfyClient } from "../../src/index.ts"
import * as Follow from "../../src/internal/follow.ts"
import * as Wire from "../../src/internal/wire.ts"
import * as Recording from "./Recording.ts"

const encodeJson = Schema.encodeOption(Schema.fromJsonString(Schema.Unknown))
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

/** A recorded text message as the client reads it, `None` for one it skips. */
export const decodeMessage = (message: unknown) => Option.flatMap(encodeJson(message), (text) => decodeFrame(text))

/** The part of a recording that both kinds have. */
type Recorded = Pick<Recording.AssetsRecording["Service"], "http" | "transcript">

/** The id of the recorder's prompt `n` (`scripts/fixtures/Scenarios.ts`). */
export const promptId = (n: number) => `00000000-0000-4000-8000-${String.padStart(`${n}`, 12, "0")}`

/** The image the success scenario saved first. */
export const savedImage = "fixture_00001_.png"

export const exchange = (exchanges: ReadonlyArray<Recording.Exchange>, name: string): Recording.Exchange =>
  Option.getOrElse(
    Array.findFirst(exchanges, (e) => e.name === name),
    () => assert.fail(`no exchange ${name}`)
  )

export const jsonBody = (e: Recording.Exchange): unknown =>
  Recording.Body.guards.Json(e.response.body) ? e.response.body.value : assert.fail(`${e.name} has no JSON body`)

export const decode = <A>(schema: Schema.Decoder<A>, value: unknown) => Schema.decodeUnknownEffect(schema)(value)

// -----------------------------------------------------------------------------
// Transcripts
// -----------------------------------------------------------------------------

/**
 * Follows a scenario's prompt `id` through its messages, as a stream would,
 * and ends it from the history when the last message says to.
 */
export const follow = Effect.fnUntraced(function* (recording: Recorded, scenario: string, id: string) {
  const transcript = yield* recording.transcript(scenario)
  const events = Array.getSomes(
    Array.map(transcript.frames, (frame) => ("binary" in frame ? Option.none() : decodeMessage(frame)))
  )
  const followed: Follow.Followed = { promptId: PromptId.make(id), previews: true, own: true }
  const finished = Effect.gen(function* () {
    const answer = Option.getOrElse(
      Array.findFirst(recording.http, (e) => e.request.url === `/history/${id}`),
      () => assert.fail(`no history of ${id}`)
    )
    const history = yield* decode(Wire.RawHistory, jsonBody(answer))
    return Follow.finish(
      Option.getOrElse(Wire.historyEntry(history, id), () => assert.fail(`${id} is not in its history`))
    )
  })
  const last = events.length - 1
  const steps = yield* Effect.forEach(events, (event, i) =>
    Follow.Reaction.$match(Follow.react(followed, event), {
      Emit: ({ step }) => Effect.succeedSome(step),
      Skip: () => Effect.succeedNone,
      Check: () => (i === last ? Effect.asSome(finished) : Effect.succeedNone)
    })
  )
  return Array.getSomes(steps)
})

// -----------------------------------------------------------------------------
// Keys the client leaves unread
// -----------------------------------------------------------------------------

/** What the client reads an answer with, and whether the answer is a record keyed by name or id. */
export interface Read {
  readonly schema: Schema.Decoder<unknown>
  readonly keyed: boolean
}

// A key a schema leaves unread, told apart from every other issue.
const unreadKey = "unread key"
const byKind = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => (Predicate.isTagged(issue, "UnexpectedKey") ? unreadKey : "other")
})

const isId = (key: string) => /^\d+$/.test(key) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/.test(key)

// A path, with each key named for what it is when it is a name or an id.
const showPath = (path: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }>, keyed: boolean) =>
  Array.join(
    Array.map(path, (segment, i) => {
      const key = Predicate.hasProperty(segment, "key") ? segment.key : segment
      if (Predicate.isNumber(key)) {
        return "[]"
      }
      const text = Predicate.isString(key) ? key : key.toString()
      return i === 0 && keyed ? "{key}" : isId(text) ? "{id}" : text
    }),
    "."
  )

/** The keys of an answer that the client's schema for it leaves unread. */
export const unread = ({ keyed, schema }: Read, value: unknown): ReadonlyArray<string> =>
  Result.match(Schema.decodeUnknownResult(schema)(value, { errors: "all", onExcessProperty: "error" }), {
    onSuccess: () => [],
    onFailure: (error) =>
      Array.filterMap(byKind(error.issue).issues, ({ message, path }) =>
        message === unreadKey ? Result.succeed(showPath(path ?? [], keyed)) : Result.failVoid
      )
  })

// -----------------------------------------------------------------------------
// The client against a recorded answer
// -----------------------------------------------------------------------------

// What ComfyUI answered, as a web response.
const responseOf = (recorded: Recording.Exchange): Response => {
  const { status, contentType, body } = recorded.response
  const text = Recording.Body.match(body, {
    Json: ({ value }) => Option.getOrElse(encodeJson(value), () => ""),
    Text: ({ value }) => value,
    Bytes: () => null,
    Empty: () => null
  })
  return new Response(text, { status, headers: contentType === undefined ? {} : { "content-type": contentType } })
}

const routeOf = (method: string, url: string) =>
  `${method} ${String.replace(Array.headNonEmpty(String.split(url, "?")), /^\/api(?=\/)/, "")}`

// ComfyUI as it answered `recorded`, to a client that asks the same route. The
// recorder asked for some without `/api`, and ComfyUI answers those the same.
const answering = (recorded: Recording.Exchange) =>
  HttpClient.make((request) => {
    const asked = routeOf(request.method, new URL(request.url).pathname)
    const route = routeOf(recorded.request.method, recorded.request.url)
    return asked === route
      ? Effect.succeed(HttpClientResponse.fromWeb(request, responseOf(recorded)))
      : Effect.die(`the client asked ${asked}, but "${recorded.name}" was ${route}`)
  })

// A WebSocket that never opens: none of these calls needs one.
const closed: Socket.WebSocketLike = {
  readyState: 3,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  close: () => undefined,
  send: () => undefined
}
const noSocket = Layer.succeed(Socket.WebSocketConstructor, () => closed)

/** Calls the client against ComfyUI's recorded answer to the request named `name`. */
export const callAgainst = <A, E>(
  { http }: Recorded,
  name: string,
  call: (comfy: ComfyClient.ComfyClient["Service"]) => Effect.Effect<A, E>
) =>
  Effect.gen(function* () {
    const client = ComfyClient.layer({ baseUrl: new URL("http://comfy.test") }).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, answering(exchange(http, name)))),
      Layer.provide(noSocket)
    )
    const services = yield* Layer.build(client)
    return yield* call(Context.get(services, ComfyClient.ComfyClient))
  }).pipe(Effect.scoped)

// -----------------------------------------------------------------------------
// FakeComfy against the recorded server
// -----------------------------------------------------------------------------

/** The body as the recorder keeps it (`scripts/fixtures/Session.ts`). */
export const bodyOf = Effect.fnUntraced(function* (response: HttpClientResponse.HttpClientResponse) {
  const bytes = new Uint8Array(yield* Effect.orDie(response.arrayBuffer))
  const contentType = response.headers["content-type"] ?? ""
  if (bytes.length === 0) {
    return Recording.Body.cases.Empty.make({})
  }
  const text = new TextDecoder().decode(bytes)
  if (String.startsWith(contentType, "application/json")) {
    return Option.match(decodeJson(text), {
      onNone: () => Recording.Body.cases.Text.make({ value: text }),
      onSome: (value) => Recording.Body.cases.Json.make({ value })
    })
  }
  return String.startsWith(contentType, "text/")
    ? Recording.Body.cases.Text.make({ value: text })
    : Recording.Body.cases.Bytes.make({ size: bytes.length })
})

/** A body's form: its kind, and for JSON whether it is a list or an object and whether it is empty. */
export const formOf = (body: Recording.Body): string =>
  Recording.Body.match(body, {
    Json: ({ value }) =>
      Array.isArray(value)
        ? value.length === 0
          ? "json []"
          : "json list"
        : Predicate.isObject(value)
          ? Record.isEmptyRecord(value)
            ? "json {}"
            : "json object"
          : Predicate.isString(value)
            ? "json string"
            : Predicate.isNumber(value)
              ? "json number"
              : Predicate.isBoolean(value)
                ? "json boolean"
                : "json null",
    Text: () => "text",
    Bytes: () => "bytes",
    Empty: () => "empty"
  })

export const decodeObject = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))

/**
 * What the scenario first sent to `POST /prompt`, with the editor workflow
 * and anything else the recorder sent beside the prompt.
 */
export const firstQueued = (transcript: Recording.Transcript): Readonly<Record<string, unknown>> =>
  Option.getOrElse(
    Array.findFirst(transcript.exchanges, ({ request }) => {
      const body = request.body
      return request.method === "POST" &&
        request.url === "/prompt" &&
        body !== undefined &&
        Recording.Body.guards.Json(body)
        ? decodeObject(body.value)
        : Option.none()
    }),
    () => ({ prompt: Option.getOrUndefined(Array.head(Record.values(transcript.prompts))) })
  )

// A binary message: its event, then its size.
const binaryFrame = (bytes: Uint8Array): Recording.Frame => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { binary: { event: bytes.length >= 4 ? view.getUint32(0) : -1, bytes: bytes.length } }
}

const decodeTextFrame = Schema.decodeUnknownEffect(Schema.fromJsonString(Recording.Frame))

// The prompt's last message: `executing` no node, for this prompt.
const Ends = Schema.Struct({
  type: Schema.Literal("executing"),
  data: Schema.Struct({ node: Schema.Null, prompt_id: Schema.String })
})
const isEnd = Schema.is(Ends)

const flags = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({ type: "feature_flags", data: {} })

/**
 * Sends `body` to the `POST /prompt` of the fake at `base`, over a socket of
 * `clientId`, and gives every message the socket gets until the prompt
 * `promptId` is over.
 */
export const runOnFake = Effect.fnUntraced(
  function* (
    base: URL,
    run: { readonly scenario: string; readonly clientId: string; readonly promptId: string; readonly body: unknown }
  ) {
    const url = new URL(`/ws?clientId=${run.clientId}`, base)
    url.protocol = "ws:"
    const socket = yield* Socket.makeWebSocket(url.href)
    const writer = yield* socket.writer
    const reader = yield* Effect.orDie(socket.reader)
    yield* Effect.orDie(Effect.flatMap(flags, (text) => writer.write(text)))
    // The fake greets a socket with `status` once it holds it, so a prompt
    // queued after that sends its messages here.
    const greeted = yield* Deferred.make<void>()
    const frames = yield* Stream.fromPull(Effect.succeed(reader.pull)).pipe(
      Stream.mapEffect((raw) => (Predicate.isString(raw) ? decodeTextFrame(raw) : Effect.succeed(binaryFrame(raw)))),
      Stream.tap((frame) =>
        Recording.frameType(frame) === "status" ? Deferred.succeed(greeted, undefined) : Effect.void
      ),
      Stream.takeUntil((frame) => isEnd(frame) && frame.data.prompt_id === run.promptId),
      Stream.runCollect,
      Effect.orDie,
      Effect.forkScoped
    )
    yield* Deferred.await(greeted)
    const client = yield* HttpClient.HttpClient
    yield* Effect.orDie(
      client.execute(HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post(new URL("/prompt", base)), run.body))
    )
    return yield* Fiber.join(frames)
  },
  Effect.scoped,
  (effect, _base, { scenario }) =>
    Effect.timeoutOrElse(effect, {
      duration: "10 seconds",
      orElse: () => Effect.die(`${scenario}: no end`)
    })
)

/**
 * The report's lines for one scenario: the messages, by type and data keys,
 * that only one of the recorded server and the fake (`ours`) sent.
 */
export const scenarioLines = (
  transcript: Recording.Transcript,
  ours: ReadonlyArray<Recording.Frame>
): readonly [alike: boolean, lines: ReadonlyArray<string>] => {
  const theirs = Recording.signature(transcript.frames)
  const fakes = Recording.signature(ours)
  const lines = [
    ...Array.map(Array.difference(theirs, fakes), (entry) => `  ComfyUI only: ${entry}`),
    ...Array.map(Array.difference(fakes, theirs), (entry) => `  fake only: ${entry}`)
  ]
  return Array.isReadonlyArrayNonEmpty(lines)
    ? [false, [`${transcript.scenario}:`, ...lines]]
    : [true, [`${transcript.scenario}: same`]]
}

/** How many of the lines are the same, as the report's header says it. */
export const same = (lines: ReadonlyArray<readonly [alike: boolean, line: unknown]>) =>
  `${Array.countBy(lines, ([alike]) => alike)} of ${lines.length} the same`
