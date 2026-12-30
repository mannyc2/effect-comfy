/** `comfy mcp`: an MCP server on stdin and stdout, as an agent's program starts one. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Fiber, Predicate, Queue, Record, Runtime, Schema, Sink, Stdio, Stream } from "effect"
import { TestClock } from "effect/testing"
import { ComfyError } from "effect-comfy"
import { FakeComfy, Samples } from "effect-comfy/testing"
import * as Cli from "../src/Cli.ts"
import { ReadonlyTemplates, readonlyTemplates } from "../src/commands/mcp.ts"
import { comfy, folderOf, layerWith, nowhere, queued, refused } from "./comfy.ts"

const toLine = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

const Answer = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.Int,
    result: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    error: Schema.optional(Schema.Struct({ code: Schema.Int, message: Schema.String }))
  })
)

// Starts `comfy mcp` with these arguments, greets it, and gives what it answers to that and to each request after.
const connect = Effect.fnUntraced(function* (args: ReadonlyArray<string>, protocolVersion = "2025-11-25") {
  const stdin = yield* Queue.unbounded<unknown>()
  const stdout = yield* Queue.unbounded<string | Uint8Array>()
  const stdio = Stdio.make({
    args: Effect.succeed([]),
    stdin: Stream.fromQueue(stdin).pipe(
      Stream.mapEffect((message) => Effect.orDie(toLine(message))),
      Stream.map((line) => `${line}\n`),
      Stream.encodeText
    ),
    stdout: () => Sink.forEach((chunk: string | Uint8Array) => Queue.offer(stdout, chunk)),
    stderr: () => Sink.drain
  })
  const serving = yield* Effect.forkScoped(Effect.provideService(comfy(["mcp", ...args]), Stdio.Stdio, stdio))
  // Each line it writes is a message of the protocol, and one with an id is an answer.
  const answers = yield* Stream.fromQueue(stdout).pipe(
    Stream.map((chunk) => (Predicate.isString(chunk) ? chunk : new TextDecoder().decode(chunk))),
    Stream.splitLines,
    Stream.filter((line) => /"id":/.test(line)),
    Stream.mapEffect((line) => Schema.decodeEffect(Answer)(line)),
    Stream.toQueue({ capacity: "unbounded" })
  )
  const ask = Effect.fnUntraced(function* (id: number, method: string, params?: unknown) {
    yield* Queue.offer(stdin, { jsonrpc: "2.0", id, method, params })
    const answer = yield* TestClock.withLive(
      Effect.raceFirst(Queue.take(answers), Effect.andThen(Fiber.join(serving), Effect.never))
    )
    assert.strictEqual(answer.id, id)
    return answer
  })
  const greeting = yield* ask(1, "initialize", {
    protocolVersion,
    capabilities: {},
    clientInfo: { name: "test", version: "0" }
  })
  yield* Queue.offer(stdin, { jsonrpc: "2.0", method: "notifications/initialized" })
  return {
    greeting: greeting.result,
    list: Effect.flatMap(ask(2, "tools/list"), ({ result }) => Schema.decodeUnknownEffect(Tools)(result)),
    call: (name: string, values: unknown) => ask(3, "tools/call", { name, arguments: values })
  }
})

const Tools = Schema.Struct({
  tools: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      description: Schema.optional(Schema.String),
      inputSchema: Schema.Struct({ properties: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)) }),
      annotations: Schema.optional(Schema.Struct({ readOnlyHint: Schema.optional(Schema.Boolean) }))
    })
  )
})

const lastPrompt = Effect.flatMap(queued, (prompts) => Effect.fromOption(Array.last(prompts)))

layer(layerWith({}), { buildPerTest: true })("comfy mcp", (it) => {
  it.effect("serves the tools, and makes one of each workflow named", () =>
    Effect.gen(function* () {
      const at = yield* folderOf({
        "draw.json": Samples.txt2img,
        "draw.template.json": {
          description: "Draws a picture",
          params: { prompt: { input: "Positive.text", description: "What to draw" }, steps: { input: "3.steps" } }
        }
      })
      const server = yield* connect([at("draw.json")])
      const { tools } = yield* server.list
      assert.deepStrictEqual(
        Array.map(tools, ({ name }) => name),
        [...Cli.tools, "draw"]
      )
      const draw = tools.at(-1)
      assert.strictEqual(draw?.description, "Draws a picture")
      assert.deepStrictEqual(Record.keys(draw?.inputSchema.properties ?? {}), ["prompt", "steps"])
      // The server's range reaches the agent. The workflow has a value for it, so it can be left out.
      assert.deepStrictEqual(draw?.inputSchema.properties?.["steps"], {
        anyOf: [{ type: "integer", minimum: 1, maximum: 10000 }, { type: "null" }]
      })

      const { result } = yield* server.call("draw", { prompt: "a fox", steps: 12 })
      assert.notStrictEqual(result?.["isError"], true)
      const { prompt } = yield* lastPrompt
      assert.strictEqual(prompt["6"]?.inputs["text"], "a fox")
      assert.strictEqual(prompt["3"]?.inputs["steps"], 12)
      // A seed that the call leaves out is drawn anew.
      assert.notStrictEqual(prompt["3"]?.inputs["seed"], 156680208700286)
    })
  )

  it.effect.each(["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"])(
    "speaks version %s of the protocol",
    (version) =>
      Effect.gen(function* () {
        const { call, greeting } = yield* connect([], version)
        assert.strictEqual(greeting?.["protocolVersion"], version)
        const { result } = yield* call("GetSystemStats", {})
        const text = yield* Schema.decodeUnknownEffect(
          Schema.Tuple([
            Schema.Struct({
              text: Schema.fromJsonString(Schema.Struct({ system: Schema.Struct({ comfyui_version: Schema.String }) }))
            })
          ])
        )(result?.["content"])
        assert.strictEqual(text[0].text.system.comfyui_version, FakeComfy.systemStats.system.comfyui_version)
        // The versions before June 2025 have no structured answers: the text is all.
        assert.strictEqual(result?.["structuredContent"] === undefined, version < "2025-06-18")
      })
  )

  it.effect.each<
    readonly [
      what: string,
      flags: ReadonlyArray<string>,
      tool: string,
      args: Readonly<Record<string, unknown>>,
      sends: unknown
    ]
  >([
    ["keeps the workflow in the files that ComfyUI saves", [], "RunTemplate", {}, { workflow: Samples.txt2imgEditor }],
    ["keeps it out of them with --no-embed", ["--no-embed"], "RunTemplate", {}, {}],
    ["also when a workflow's own tool runs it", ["--no-embed"], "draw", {}, {}],
    [
      "but for what a call itself asks to keep",
      ["--no-embed"],
      "RunTemplate",
      { extraData: { extra_pnginfo: { by: "me" } } },
      { by: "me" }
    ]
  ])("%s", ([, flags, tool, args, sends]) =>
    Effect.gen(function* () {
      const at = yield* folderOf({ "draw.json": Samples.txt2imgEditor })
      const { call } = yield* connect([...flags, at("draw.json")])
      const source = { _tag: "Inline", workflow: Samples.txt2imgEditor }
      yield* call(tool, tool === "draw" ? args : { source, ...args })
      assert.deepStrictEqual((yield* lastPrompt).extra_data?.extra_pnginfo, sends)
    })
  )

  it.effect("--readonly serves the tools that change nothing, and no others", () =>
    Effect.gen(function* () {
      const server = yield* connect(["--readonly"])
      const { tools } = yield* server.list
      assert.isTrue(Array.every(tools, ({ annotations }) => annotations?.readOnlyHint === true))
      assert.deepStrictEqual(
        Array.map(tools, ({ name }) => name),
        [
          "GetSystemStats",
          "GetFeatures",
          "GetObjectInfo",
          "SearchNodes",
          "SuggestNodes",
          "GetNodeReplacements",
          "ListModelFolders",
          "ListModels",
          "GetModelMetadata",
          "ListEmbeddings",
          "GetQueue",
          "GetHistory",
          "ListJobs",
          "GetJob",
          "GetImage",
          "WatchPrompt",
          "DescribeTemplate",
          "ListWorkflows",
          "GetWorkflow",
          "ListTemplates",
          "SearchTemplates",
          "ListAssets",
          "GetAsset",
          "GetAssetContent",
          "HasAssetHash",
          "ListAssetTags",
          "RefineAssetTags"
        ]
      )
      assert.isDefined((yield* server.call("Run", { workflow: Samples.txt2img })).error)
      assert.isDefined((yield* server.call("ClearQueue", {})).error)
      const { posted } = yield* FakeComfy.Fake
      assert.deepStrictEqual([yield* posted("/prompt"), yield* posted("/queue")], [[], []])
    })
  )

  it.effect("says where nothing answers that could describe its workflow", () =>
    Effect.gen(function* () {
      const at = yield* folderOf({ "fox.json": Samples.txt2img })
      const { err, error } = yield* refused(["mcp", at("fox.json")], nowhere)
      assert.instanceOf(error, ComfyError.ComfyRequestError)
      assert.include(err.at(-1), "No answer from ComfyUI at http://127.0.0.1:1/. Start it there")
    })
  )

  it.effect("--readonly refuses a workflow before it reads the file or the variables", () =>
    Effect.gen(function* () {
      const { err, error } = yield* refused(["mcp", "--readonly", "gone.json"], {
        COMFY_HOST_URL: "not a url",
        COMFY_BACKEND: "INVALID UPPER"
      })
      assert.instanceOf(error, ReadonlyTemplates)
      assert.strictEqual(error[Runtime.errorReported], false)
      assert.include(Array.join(err, "\n"), readonlyTemplates)
    })
  )
})
