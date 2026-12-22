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
 * the new report, but every difference must also be one `known` lists with
 * its reason.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Option,
  Predicate,
  Record,
  Result,
  Schema,
  Stream,
  String
} from "effect"
import { HttpBody, HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http"
import { Socket } from "effect/socket"
import { ComfyConnection, ComfySchema } from "../../src/index.ts"
import { FakeComfyNode } from "../FakeComfyNode.ts"
import * as Recording from "./Recording.ts"

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))
const decodeFrame = Schema.decodeUnknownEffect(Schema.fromJsonString(Recording.Frame))

/** The image the success scenario saved, which the recorder uploaded. */
const savedImage = "fixture_00001_.png"

// What the recorder sent for a form field: text, or a file by name and size.
const FormField = Schema.Union([Schema.String, Schema.Struct({ file: Schema.String, bytes: Schema.Int })])
const decodeForm = Schema.decodeUnknownEffect(Schema.Record(Schema.String, FormField))

// The recorded request, with its body: JSON, or the form the recorder uploaded.
const requestOf = Effect.fnUntraced(function* (exchange: Recording.Exchange, base: URL, image: Uint8Array) {
  const plain = HttpClientRequest.make(exchange.request.method)(new URL(exchange.request.url, base))
  const body = exchange.request.body
  if (body === undefined || !Recording.Body.guards.Json(body)) {
    return plain
  }
  if (!String.startsWith(exchange.request.url, "/upload/")) {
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

// A body's JSON value, or its form.
const valueOf = (body: Recording.Body): unknown => (Recording.Body.guards.Json(body) ? body.value : formOf(body))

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

const decodeObject = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))

/**
 * The fake decides how a prompt ends from the class types in it (`Fails`,
 * `Interrupted`); a node of that class, added to the recorded prompt, carries
 * them here.
 */
const endings: Readonly<Record<string, string>> = {
  error: "Fails",
  interrupt: "Interrupted"
}

// The recorded prompt, with a node whose class makes the fake end it as
// ComfyUI did. A recorded prompt that is not an object fails the test, rather
// than being swapped for another prompt the report would not mention.
const withEnding = (prompt: unknown, scenario: string): Effect.Effect<unknown> =>
  Option.match(Record.get(endings, scenario), {
    onNone: () => Effect.succeed(prompt),
    onSome: (classType) =>
      Option.match(decodeObject(prompt), {
        onNone: () => Effect.die(`${scenario}: the recorded prompt is not an object, so no ending node can be added`),
        onSome: (nodes) => Effect.succeed({ ...nodes, ending: { class_type: classType, inputs: {} } })
      })
  })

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

// Runs the scenario's first prompt on the fake, with what the recorder sent
// beside it, and reads every message its socket gets until the prompt is
// over. The fake's run differs from the recorded one in the prompt and client
// ids, and, for the error and interrupt scenarios, in the `ending` node
// `withEnding` adds so the fake ends the prompt as ComfyUI did.
const runOnFake = Effect.fnUntraced(
  function* (transcript: Recording.Transcript, base: URL) {
    const promptId = yield* ComfySchema.randomPromptId
    const clientId = "conformance"
    const url = new URL(`/ws?clientId=${clientId}`, base)
    url.protocol = "ws:"
    const socket = yield* Socket.makeWebSocket(url.href)
    const writer = yield* socket.writer
    const reader = yield* Effect.orDie(socket.reader)
    yield* Effect.orDie(Effect.flatMap(flags, (text) => writer.write(text)))
    // The fake greets a socket with `status` once it holds it, so a prompt
    // queued after that sends its messages here.
    const greeted = yield* Deferred.make<void>()
    const frames = yield* Stream.fromPull(Effect.succeed(reader.pull)).pipe(
      Stream.mapEffect((raw) => (Predicate.isString(raw) ? decodeFrame(raw) : Effect.succeed(binaryFrame(raw)))),
      Stream.tap((frame) =>
        Recording.frameType(frame) === "status" ? Deferred.succeed(greeted, undefined) : Effect.void
      ),
      Stream.takeUntil((frame) => isEnd(frame) && frame.data.prompt_id === promptId),
      Stream.runCollect,
      Effect.orDie,
      Effect.forkScoped
    )
    yield* Deferred.await(greeted)
    const client = yield* HttpClient.HttpClient
    const queued = firstQueued(transcript)
    const prompt = yield* withEnding(queued.prompt, transcript.scenario)
    yield* Effect.orDie(
      client.execute(
        HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post(new URL("/prompt", base)), {
          ...queued,
          prompt,
          prompt_id: promptId,
          client_id: clientId
        })
      )
    )
    return yield* Fiber.join(frames)
  },
  Effect.scoped,
  (effect, transcript) =>
    Effect.timeoutOrElse(effect, {
      duration: "10 seconds",
      orElse: () => Effect.die(`${transcript.scenario}: no end`)
    })
)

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

const rejects = "the fake checks nothing about a prompt, and rejects only the `BadNode` class"
const ownIds = "the fake ran the scenarios' prompts under fresh ids, not the recorded ones"

/**
 * Where the fake knowingly answers otherwise than ComfyUI, by exchange or
 * scenario, and why. The test fails on a difference this does not list, and
 * on a listed one that is gone, so the list only shrinks: making the fake
 * answer as ComfyUI does means deleting its line. A new report accepted with
 * `vitest -u` cannot hide a regression this way.
 */
const known: Readonly<Record<string, string>> = {
  "a saved image": "the fake's prompts save `ComfyUI_00001_.png`, whatever their filename prefix",
  "one node class": "the fake knows the node classes of its samples, which do not include `EmptyImage`",
  "an empty model folder": "the fake has sample checkpoints; a clean ComfyUI has none",
  embeddings: "the fake has a sample embedding; a clean ComfyUI has none",
  "custom node templates": "the fake serves a custom node's templates; a clean ComfyUI has no custom nodes",
  "reject an unknown node class": rejects,
  "reject no output node": rejects,
  "reject values out of range or not among the choices": rejects,
  "reject a required input missing": rejects,
  "reject a link to a node that is not there": rejects,
  "history of the success prompt": ownIds,
  "history of the cached prompt": ownIds,
  "history of the failing prompt": ownIds,
  "history of the interrupted prompt": ownIds,
  "the success job": ownIds,
  "the failed job": ownIds,
  "the cancelled job": ownIds,
  "workflows before any are saved": "the fake starts with sample workflows saved; a clean ComfyUI starts with none",
  success: "the fake sends a preview while a prompt runs; ComfyUI on a CPU sent none"
}

const olderFlags = "the fake announces the feature flags of ComfyUI 0.46; 0.48 has two more"

// What the fake answers otherwise than ComfyUI `version`: also the scenarios
// that differ only by what ComfyUI added since the version the fake follows.
const knownFor = (version: string): Readonly<Record<string, string>> =>
  String.startsWith(version, "0.46.")
    ? known
    : { ...known, cached: olderFlags, error: olderFlags, interrupt: olderFlags }

// How many of the lines are the same, as the report's header says it.
const same = (lines: ReadonlyArray<readonly [boolean, unknown]>) =>
  `${Array.countBy(lines, ([alike]) => alike)} of ${lines.length} the same`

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
            const { baseUrl: base } = yield* ComfyConnection.ComfyConnection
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

            const differing = [
              ...Array.filterMap(Array.zip(recording.http, exchanges), ([exchange, [alike]]) =>
                alike ? Result.failVoid : Result.succeed(exchange.name)
              ),
              ...Array.filterMap(Array.zip(recording.manifest.scenarios, scenarios), ([scenario, [alike]]) =>
                alike ? Result.failVoid : Result.succeed(scenario)
              )
            ]
            assert.deepStrictEqual(
              Array.filter(differing, (name) => !Record.has(knownFor(version), name)),
              [],
              "the fake answers these otherwise than ComfyUI, and `known` does not say why"
            )
            // An older recording may not have asked what `known` names.
            const asked = [...Array.map(recording.http, (exchange) => exchange.name), ...recording.manifest.scenarios]
            assert.deepStrictEqual(
              Array.filter(
                Record.keys(knownFor(version)),
                (name) => Array.contains(asked, name) && !Array.contains(differing, name)
              ),
              [],
              "the fake now answers these as ComfyUI does: delete them from `known`"
            )
          }),
        { timeout: 60_000 }
      )

      if (Recording.hasJobs(version)) {
        it.effect("refuses the job queries ComfyUI refuses, with ComfyUI's own answers", () =>
          Effect.gen(function* () {
            const recording = yield* Recording.Recording
            const { baseUrl: base } = yield* ComfyConnection.ComfyConnection
            const client = yield* HttpClient.HttpClient
            // The answers that do not depend on which prompts the server ran.
            const answers = Array.filter(
              recording.http,
              (exchange) =>
                String.startsWith(exchange.request.url, "/api/jobs") &&
                (exchange.response.status !== 200 || exchange.name === "jobs of an unknown workflow")
            )
            assert.isAbove(answers.length, 0)
            for (const exchange of answers) {
              const response = yield* Effect.orDie(
                client.execute(HttpClientRequest.get(new URL(exchange.request.url, base)))
              )
              assert.deepStrictEqual(
                [response.status, valueOf(yield* bodyOf(response))],
                [exchange.response.status, valueOf(exchange.response.body)],
                exchange.name
              )
            }
          })
        )
      }
    }
  )
}
