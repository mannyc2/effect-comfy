/**
 * FakeComfy against what a real ComfyUI answered (`Recording.ts`): every
 * recorded request is sent to the fake, in order, and every scenario's prompt
 * is run on it, to see where the fake answers otherwise.
 *
 * The fake holds other data than the recorded server (other node classes,
 * other files), so answers are compared by their form: the status, the kind
 * of body, and for a WebSocket the messages and the keys of their data. The
 * report, `__snapshots__/fake-<version>.txt`, has a line per difference; a
 * change to the fake shows up as a change to that file. `vitest -u` writes
 * the new report.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option, Predicate, Queue, Record, Ref, Schema, String } from "effect"
import { HttpBody, HttpClient, HttpClientRequest, type HttpClientResponse, HttpServer } from "effect/http"
import { Socket } from "effect/socket"
import { FakeComfyNode } from "../FakeComfyNode.ts"
import * as Recording from "./Recording.ts"

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))
const decodeFrame = Schema.decodeUnknownEffect(Schema.fromJsonString(Recording.Frame))

/** The image the success scenario saved, which the recorder uploaded. */
const savedImage = "fixture_00001_.png"

// What the recorder sent for a form field: text, or a file by name and size.
const FormField = Schema.Union([Schema.String, Schema.Struct({ file: Schema.String, bytes: Schema.Int })])
const decodeForm = Schema.decodeUnknownEffect(Schema.Record(Schema.String, FormField))

const baseUrl = Effect.gen(function* () {
  const { address } = yield* HttpServer.HttpServer
  return "port" in address
    ? new URL(`http://127.0.0.1:${address.port}`)
    : yield* Effect.die("the fake ComfyUI must listen on TCP")
})

// The recorded request, with its body: JSON, or the form the recorder uploaded.
const requestOf = Effect.fnUntraced(function* (exchange: Recording.Exchange, base: URL, image: Uint8Array) {
  const plain = HttpClientRequest.make(exchange.request.method)(new URL(exchange.request.url, base))
  const body = exchange.request.body
  if (body === undefined || !Recording.Body.guards.Json(body)) {
    return plain
  }
  if (!String.startsWith("/upload/")(exchange.request.url)) {
    return HttpClientRequest.bodyJsonUnsafe(plain, body.value)
  }
  const form = yield* Effect.orDie(decodeForm(body.value))
  return HttpClientRequest.setBody(
    plain,
    HttpBody.formDataRecord(
      Record.map(form, (field) =>
        Predicate.isString(field) ? field : new File([image.slice()], field.file, { type: "image/png" })
      )
    )
  )
})

// The body as the recorder keeps it (`scripts/fixtures/Session.ts`).
const bodyOf = Effect.fnUntraced(function* (response: HttpClientResponse.HttpClientResponse) {
  const bytes = new Uint8Array(yield* Effect.orDie(response.arrayBuffer))
  const contentType = response.headers["content-type"] ?? ""
  if (bytes.length === 0) {
    return Recording.Body.cases.Empty.make({})
  }
  const text = new TextDecoder().decode(bytes)
  if (String.startsWith("application/json")(contentType)) {
    return Option.match(yield* Effect.option(decodeJson(text)), {
      onNone: () => Recording.Body.cases.Text.make({ value: text }),
      onSome: (value) => Recording.Body.cases.Json.make({ value })
    })
  }
  return String.startsWith("text/")(contentType)
    ? Recording.Body.cases.Text.make({ value: text })
    : Recording.Body.cases.Bytes.make({ size: bytes.length })
})

// A body's form: its kind, and for JSON whether it is a list or an object and
// whether it is empty.
const formOf = (body: Recording.Body): string =>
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
          : `json ${typeof value}`,
    Text: () => "text",
    Bytes: () => "bytes",
    Empty: () => "empty"
  })

// One line of the report: an exchange, and how the fake's answer differs.
const exchangeLine = Effect.fnUntraced(function* (exchange: Recording.Exchange, base: URL, image: Uint8Array) {
  const client = yield* HttpClient.HttpClient
  const response = yield* Effect.orDie(client.execute(yield* requestOf(exchange, base, image)))
  const theirs = `${exchange.response.status} ${formOf(exchange.response.body)}`
  const ours = `${response.status} ${formOf(yield* bodyOf(response))}`
  return theirs === ours
    ? ([true, `${exchange.name}: same`] as const)
    : ([false, `${exchange.name}: ComfyUI ${theirs}, fake ${ours}`] as const)
})

// A binary message: its event, then its size.
const binaryFrame = (bytes: Uint8Array): Recording.Frame => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { binary: { event: bytes.length >= 4 ? view.getUint32(0) : -1, bytes: bytes.length } }
}

// The prompt's last message: `executing` no node, for this prompt.
const Ends = Schema.Struct({
  type: Schema.Literal("executing"),
  data: Schema.Struct({ node: Schema.Null, prompt_id: Schema.String })
})
const isEnd = Schema.is(Ends)

/**
 * The fake decides how a prompt ends from words in its body (`Fails`,
 * `Interrupted`); the client id carries them here.
 */
const endings: Readonly<Record<string, string>> = {
  success: "",
  cached: "",
  error: "-Fails",
  interrupt: "-Interrupted"
}

const decodeObject = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))

// What the scenario first sent to `POST /prompt`, with the editor workflow
// and anything else the recorder sent beside the prompt.
const firstQueued = (transcript: Recording.Transcript): Readonly<Record<string, unknown>> =>
  Option.getOrElse(
    Array.findFirst(transcript.exchanges, (exchange) => {
      const body = exchange.request.body
      return exchange.request.method === "POST" &&
        exchange.request.url === "/prompt" &&
        body !== undefined &&
        Recording.Body.guards.Json(body)
        ? decodeObject(body.value)
        : Option.none()
    }),
    () => ({ prompt: Option.getOrUndefined(Array.head(Record.values(transcript.prompts))) })
  )

// Runs the scenario's first prompt on the fake, as the recorder sent it, and
// reads every message its socket gets until the prompt is over.
const runOnFake = Effect.fnUntraced(function* (transcript: Recording.Transcript, base: URL) {
  const promptId = `fake-${transcript.scenario}`
  const clientId = `conformance${endings[transcript.scenario] ?? ""}`
  const url = new URL(`/ws?clientId=${clientId}`, base)
  url.protocol = "ws:"
  const socket = yield* Socket.makeWebSocket(url.href)
  const writer = yield* socket.writer
  const reader = yield* Effect.orDie(socket.reader)
  yield* Effect.orDie(Effect.flatMap(flags, (text) => writer.write(text)))
  const incoming = yield* Queue.unbounded<Recording.Frame>()
  yield* Effect.forever(
    Effect.flatMap(reader.pull, (chunk) =>
      Effect.forEach(
        chunk,
        (raw) =>
          Predicate.isString(raw)
            ? Effect.flatMap(Effect.orDie(decodeFrame(raw)), (frame) => Queue.offer(incoming, frame))
            : Queue.offer(incoming, binaryFrame(raw)),
        { discard: true }
      )
    )
  ).pipe(Effect.ignore, Effect.forkScoped)
  const frames = yield* Ref.make<ReadonlyArray<Recording.Frame>>([])
  const takeUntil = (done: (frame: Recording.Frame) => boolean) =>
    Queue.take(incoming).pipe(
      Effect.tap((frame) => Ref.update(frames, (all) => [...all, frame])),
      Effect.repeat({ until: (frame) => done(frame) }),
      Effect.timeoutOrElse({ duration: "10 seconds", orElse: () => Effect.die(`${transcript.scenario}: no end`) })
    )
  yield* takeUntil((frame) => "type" in frame && frame.type === "status")
  const client = yield* HttpClient.HttpClient
  yield* Effect.orDie(
    client.execute(
      HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post(new URL("/prompt", base)), {
        ...firstQueued(transcript),
        prompt_id: promptId,
        client_id: clientId
      })
    )
  )
  yield* takeUntil((frame) => isEnd(frame) && frame.data.prompt_id === promptId)
  return yield* Ref.get(frames)
}, Effect.scoped)

// The report's lines for one scenario: the messages, by type and data keys,
// that only one of the two sent.
const scenarioLines = Effect.fnUntraced(function* (transcript: Recording.Transcript, base: URL) {
  const theirs = Recording.signature(transcript.frames)
  const ours = Recording.signature(yield* runOnFake(transcript, base))
  const lines = [
    ...Array.map(Array.difference(theirs, ours), (entry) => `  ComfyUI only: ${entry}`),
    ...Array.map(Array.difference(ours, theirs), (entry) => `  fake only: ${entry}`)
  ]
  return Array.isReadonlyArrayNonEmpty(lines)
    ? ([false, [`${transcript.scenario}:`, ...lines]] as const)
    : ([true, [`${transcript.scenario}: same`]] as const)
})

// How many of the lines are the same, as the report's header says it.
const same = (lines: ReadonlyArray<readonly [boolean, unknown]>) =>
  `${Array.filter(lines, ([alike]) => alike).length} of ${lines.length} the same`

const flags = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({ type: "feature_flags", data: {} })

for (const version of Recording.recorded) {
  layer(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer), Layer.merge(FakeComfyNode)))(
    `FakeComfy against ComfyUI ${version}`,
    (it) => {
      it.effect(
        "answers every recorded request and scenario as ComfyUI did, or the report says how not",
        ({ expect }) =>
          Effect.gen(function* () {
            const recording = yield* Recording.Recording
            const base = yield* baseUrl
            const image = yield* recording.image(savedImage)
            const exchanges = yield* Effect.forEach(recording.http, (exchange) => exchangeLine(exchange, base, image))
            const scenarios = yield* Effect.forEach(recording.manifest.scenarios, (scenario) =>
              Effect.flatMap(recording.transcript(scenario), (transcript) => scenarioLines(transcript, base))
            )
            const report = Array.join(
              [
                `ComfyUI ${version}`,
                `requests: ${same(exchanges)}`,
                `scenarios: ${same(scenarios)}`,
                "",
                "== requests",
                ...Array.map(exchanges, ([, line]) => line),
                "",
                "== scenarios",
                ...Array.flatMap(scenarios, ([, lines]) => lines),
                ""
              ],
              "\n"
            )
            assert.strictEqual(exchanges.length, recording.http.length)
            yield* Effect.promise(() => expect(report).toMatchFileSnapshot(`./__snapshots__/fake-${version}.txt`))
          }),
        { timeout: 60_000 }
      )
    }
  )
}
