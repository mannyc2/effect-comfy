/**
 * Any group's procedures as MCP tools, by what an agent gets: the tools with
 * their inputs, what a call gives the procedure, and what it answers.
 */
import { assert, describe, layer } from "@effect/vitest"
import { Array, Bytes, Effect, Queue, Record, Schema, Stream, String } from "effect"
import { Tool } from "effect/ai"
import type { Headers } from "effect/http"
import { OpenRpc, Rpc, RpcGroup, RpcTest } from "effect/rpc"
import { RpcMcp } from "../../src/mcp/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import { answerOf, connect, errorOf, textOf } from "./session.ts"

class Busy extends Schema.TaggedError<Busy, { readonly brand: unique symbol }>()("Busy", {
  message: Schema.String,
  ahead: Schema.Int
}) {}

class Point extends Schema.Class<Point, { readonly brand: unique symbol }>("Point")({
  x: Schema.Finite,
  y: Schema.Finite
}) {}

/** A payload without fields that is an instance all the same. */
class Nothing extends Schema.Class<Nothing, { readonly brand: unique symbol }>("Nothing")({}) {}

const Caller = Schema.Struct({ authorization: Schema.optionalKey(Schema.String) })

/** Procedures with an answer and a payload of each shape, most of which answer with what they were given. */
class Shapes extends RpcGroup.make(
  Rpc.make("Version", { success: Schema.Struct({ version: Schema.String }) })
    .annotate(OpenRpc.Description, "Which version runs.")
    .annotate(Tool.Readonly, true),
  Rpc.make("models.list", { success: Schema.Array(Schema.String) }).annotate(Tool.Readonly, true),
  Rpc.make("models.clear").annotate(Tool.Destructive, true),
  Rpc.make("Picture", { success: Schema.Uint8Array }),
  Rpc.make("Poster", { success: Schema.Uint8Array }),
  Rpc.make("Model", { success: Schema.Uint8Array }),
  Rpc.make("Queue", { error: Busy }),
  Rpc.make("Count", { payload: { to: Schema.Int }, success: Schema.Int, stream: true }),
  Rpc.make("Previews", { success: Schema.Struct({ images: Schema.Array(Schema.Uint8Array) }), stream: true }),
  Rpc.make("Chunks", { success: Schema.Uint8Array, stream: true }),
  Rpc.make("Who", { success: Caller }),
  Rpc.make("WhoStream", { success: Caller, stream: true }),
  Rpc.make("Tick", { payload: {}, success: Schema.Struct({ given: Schema.Unknown }) }),
  Rpc.make("Ping", { payload: Schema.Undefined, success: Schema.Struct({ pong: Schema.Boolean }) }),
  Rpc.make("Rest", { payload: Nothing, success: Schema.Struct({ rested: Schema.Boolean }) }),
  Rpc.make("Tag", {
    payload: Schema.Record(Schema.String, Schema.String),
    success: Schema.Struct({ given: Schema.Unknown })
  }),
  Rpc.make("Plot", { payload: Point, success: Schema.Struct({ point: Schema.Boolean, x: Schema.Finite }) }),
  Rpc.make("Find", {
    payload: Schema.Union([
      Schema.Struct({ by: Schema.Literal("id"), value: Schema.Int }),
      Schema.Struct({ by: Schema.Literal("name"), value: Schema.String, exact: Schema.optionalKey(Schema.Boolean) })
    ]),
    success: Schema.Union([Schema.Struct({ given: Schema.Unknown }), Schema.Struct({ missing: Schema.Boolean })])
  })
) {}

const isPoint = Schema.is(Point)
const isNothing = Schema.is(Nothing)

const callerOf = (headers: Headers.Headers) => Record.filter(headers, (_value, name) => name === "authorization")

const poster = Bytes.concat([FakeComfy.imageBytes, new Uint8Array(8 * 1024 * 1024)])

const Handlers = Shapes.toLayer({
  Version: () => Effect.succeed({ version: "0.48.0" }),
  "models.list": () => Effect.succeed(["sdxl", "flux"]),
  "models.clear": () => Effect.void,
  Picture: () => Effect.succeed(FakeComfy.imageBytes),
  Poster: () => Effect.succeed(poster),
  Model: () => Effect.succeed(new Uint8Array([1, 2, 3])),
  Queue: () => new Busy({ message: "3 prompts are ahead", ahead: 3 }),
  Count: ({ to }) => Stream.take(Stream.range(1, 9), to),
  Previews: () => Stream.make({ images: [] }, { images: [FakeComfy.previewBytes] }),
  Chunks: () => Stream.make(new Uint8Array([1]), new Uint8Array([2])),
  Who: (_payload, { headers }) => Effect.succeed(callerOf(headers)),
  WhoStream: (_payload, { headers }) => Stream.succeed(callerOf(headers)),
  Tick: (given) => Effect.succeed({ given }),
  Ping: () => Effect.succeed({ pong: true }),
  Rest: (given) => Effect.succeed({ rested: isNothing(given) }),
  Tag: (given) => Effect.succeed({ given }),
  Plot: (point) => Effect.succeed({ point: isPoint(point), x: point.x }),
  Find: (given) => Effect.succeed({ given })
})

type Procedure = Rpc.Tag<RpcGroup.Rpcs<typeof Shapes>>

type Arguments = Readonly<Record<string, unknown>>

/** A session with a server that has these procedures as tools. */
const tools = <RH = never>(expose: ReadonlyArray<Procedure>, headers?: Effect.Effect<Headers.Input, never, RH>) =>
  connect(RpcMcp.layer(Shapes, { client: RpcTest.makeClient(Shapes, { flatten: true }), expose, headers }))

/** What the tool of `procedure`, the server's only one, answers. */
const call = Effect.fnUntraced(function* (procedure: Procedure, given: Arguments = {}) {
  const session = yield* tools([procedure])
  return yield* session.callTool({ name: RpcMcp.toolName(procedure), arguments: given })
})

const tooLong = String.repeat("x", 65)

/** Procedures that can not be tools, or not beside each other. */
class Misfits extends RpcGroup.make(
  Rpc.make("models.list"),
  Rpc.make("models_list"),
  Rpc.make(tooLong),
  Rpc.make(""),
  Rpc.make("Shout", { payload: Schema.String }),
  Rpc.make("Say", { payload: Schema.Union([Schema.String, Schema.Struct({ word: Schema.String })]) })
) {}

layer(Handlers)("RpcMcp", (it) => {
  describe("the tools", () => {
    it.effect("are the procedures named, with their descriptions and hints", () =>
      Effect.gen(function* () {
        const listed = yield* (yield* tools(["Version", "models.clear", "Tick"])).listTools()
        assert.deepStrictEqual(
          Array.map(listed.tools, ({ annotations, description, name }) => [
            name,
            description,
            annotations?.readOnlyHint,
            annotations?.destructiveHint
          ]),
          [
            ["Version", "Which version runs.", true, false],
            ["models_clear", undefined, false, true],
            // MCP takes a tool without hints for one that can destroy something.
            ["Tick", undefined, false, true]
          ]
        )
      })
    )

    it.effect.each<
      readonly [what: string, expose: ReadonlyArray<string>, problems: readonly [string, ...ReadonlyArray<string>]]
    >([
      [
        "two procedures of one name",
        ["models.list", "models_list"],
        ['"models.list" and "models_list" would both be the tool models_list']
      ],
      ["a name too long", [tooLong], [`tool name "${tooLong}" is longer than 64 characters`]],
      ["an empty name", [""], ["a procedure's tag is empty, and its tool is named after its tag"]],
      ["a procedure the group does not have", ["Nope"], ['"Nope" is not a procedure of the group']],
      [
        "payloads that are not an object, or may be something else",
        ["Shout", "Say"],
        [
          '"Shout" takes a payload that is not an object, and an MCP tool takes its arguments as one',
          '"Say" takes a payload that is not an object, and an MCP tool takes its arguments as one'
        ]
      ]
    ])("refuse %s", ([_what, expose, problems]) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(connect(RpcMcp.layer(Misfits, { client: Effect.never, expose })))
        assert.deepStrictEqual(error, new RpcMcp.DefinitionError({ problems }))
      })
    )

    // MCP wants an object at the root, and some model providers refuse `anyOf` there.
    it.effect.each<
      readonly [what: string, procedure: Procedure, inputs: ReadonlyArray<string>, required: ReadonlyArray<string>]
    >([
      ["no payload", "Ping", [], []],
      ["a payload without fields", "Tick", [], []],
      ["any keys", "Tag", [], []],
      ["a class", "Plot", ["x", "y"], ["x", "y"]],
      ["a union of objects, with the inputs of them all", "Find", ["by", "value", "exact"], ["by", "value"]]
    ])("take an object for %s", ([_what, procedure, inputs, required]) =>
      Effect.gen(function* () {
        const { tools: listed } = yield* (yield* tools([procedure])).listTools()
        assert.deepStrictEqual(
          Array.map(listed, ({ inputSchema: { anyOf, properties, required: needed, type } }) => [
            type,
            anyOf,
            Record.keys(properties ?? {}),
            needed ?? []
          ]),
          [["object", undefined, inputs, required]]
        )
      })
    )
  })

  describe("a call", () => {
    it.effect.each<readonly [what: string, procedure: Procedure, given: Arguments, answer: unknown]>([
      ["no payload", "Ping", {}, { pong: true }],
      ["an empty payload", "Tick", {}, { given: {} }],
      ["an instance of a class without fields", "Rest", {}, { rested: true }],
      ["the keys given", "Tag", { mood: "calm" }, { given: { mood: "calm" } }],
      ["an instance of a class", "Plot", { x: 1, y: 2 }, { point: true, x: 1 }],
      [
        "one object of a union",
        "Find",
        { by: "name", value: "fox", exact: true },
        { given: { by: "name", value: "fox", exact: true } }
      ]
    ])("gives the procedure %s", ([_what, procedure, given, answer]) =>
      Effect.gen(function* () {
        assert.deepStrictEqual(answerOf(yield* call(procedure, given)), answer)
      })
    )

    it.effect.each<readonly [what: string, procedure: Procedure, given: Arguments, said: string]>([
      ["a mix of a union's objects", "Find", { by: "id", value: "fox" }, "value"],
      ["an argument the procedure does not have", "Count", { to: 1, form: 2 }, "form"]
    ])("refuses %s, by its name", ([_what, procedure, given, said]) =>
      Effect.gen(function* () {
        const result = yield* call(procedure, given)
        assert.isTrue(result.isError)
        assert.include(textOf(result), said)
      })
    )

    it.effect.each<readonly [what: string, procedure: Procedure, answer: unknown, content: string]>([
      ["an object as it is", "Version", { version: "0.48.0" }, '{"version":"0.48.0"}'],
      ["another value as { value }", "models.list", { value: ["sdxl", "flux"] }, '{"value":["sdxl","flux"]}'],
      ["nothing without a value, not { value: null }", "models.clear", undefined, ""],
      ["a picture as one", "Picture", undefined, "image"],
      [
        "a picture too large for a model by its size, its type and why",
        "Poster",
        undefined,
        `Binary payload (${poster.length} bytes, image/png): over 8 MiB, the most a model is sent`
      ],
      [
        "a stream of bytes by its count and last element",
        "Chunks",
        { count: 2, last: "Ag==" },
        '{"count":2,"last":"Ag=="}'
      ],
      [
        "other bytes by their size, their type and why",
        "Model",
        undefined,
        "Binary payload (3 bytes, application/octet-stream): not a PNG, JPEG, GIF or WebP"
      ]
    ])("answers %s", ([_what, procedure, answer, content]) =>
      Effect.gen(function* () {
        const result = yield* call(procedure)
        assert.isNotTrue(result.isError)
        assert.deepStrictEqual([result.structuredContent, textOf(result)], [answer, content])
      })
    )

    // The whole error, not only its message: an agent needs the rest to act on it.
    it.effect("answers a declared error whole", () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* errorOf(yield* call("Queue")), {
          _tag: "Busy",
          message: "3 prompts are ahead",
          ahead: 3
        })
      })
    )
  })

  describe("a stream", () => {
    const Progress = Schema.Array(
      Schema.Struct({
        method: Schema.Literal("notifications/progress"),
        payload: Schema.Struct({
          progressToken: Schema.String,
          progress: Schema.Finite,
          message: Schema.optionalKey(Schema.String)
        })
      })
    )

    it.effect.each<
      readonly [
        what: string,
        procedure: Procedure,
        given: Arguments,
        token: string | undefined,
        answer: unknown,
        messages: ReadonlyArray<string | undefined>
      ]
    >([
      ["sends each element to a caller that asked", "Count", { to: 3 }, "t", { count: 3, last: 3 }, ["1", "2", "3"]],
      ["sends none to one that did not", "Count", { to: 3 }, undefined, { count: 3, last: 3 }, []],
      ["answers without a last element when it had none", "Count", { to: 0 }, "t", { count: 0 }, []],
      // A preview as base64 would be tens of kilobytes that an agent has no use for.
      [
        "sends an element that holds bytes without them",
        "Previews",
        {},
        "t",
        { count: 2, last: { images: ["/9j/4AECAw=="] } },
        ['{"images":[]}', undefined]
      ]
    ])("%s", ([_what, procedure, given, token, answer, messages]) =>
      Effect.gen(function* () {
        const { callTool, notifications } = yield* tools([procedure])
        const result = yield* callTool({
          name: procedure,
          arguments: given,
          ...(token === undefined ? {} : { _meta: { progressToken: token } })
        })
        assert.deepStrictEqual(answerOf(result), answer)
        const sent = yield* Schema.decodeUnknownEffect(Progress)(yield* Queue.clear(notifications))
        assert.deepStrictEqual(
          Array.map(sent, ({ payload }) => [payload.progressToken, payload.progress, payload.message]),
          Array.map(messages, (message, index) => ["t", index + 1, message])
        )
      })
    )
  })

  describe("the headers", () => {
    const authorization = "Bearer s3cret"

    it.effect.each<
      readonly [what: string, procedure: Procedure, headers: Effect.Effect<Headers.Input> | undefined, answer: unknown]
    >([
      ["go with a call", "Who", Effect.succeed({ authorization }), { authorization }],
      ["go with a stream", "WhoStream", Effect.succeed({ authorization }), { count: 1, last: { authorization } }],
      ["are none for a request that did not come over HTTP", "Who", undefined, {}]
    ])("%s", ([_what, procedure, headers, answer]) =>
      Effect.gen(function* () {
        const { callTool } = yield* tools([procedure], headers)
        assert.deepStrictEqual(answerOf(yield* callTool({ name: procedure, arguments: {} })), answer)
      })
    )
  })
})
