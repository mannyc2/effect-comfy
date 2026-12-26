import { assert, layer } from "@effect/vitest"
import { Array, Bytes, Effect, Formatter, Layer, Option, Record, Redacted, Ref, Schema, String } from "effect"
import { McpSchema, McpProtocol, McpTest } from "effect/ai"
import { HttpClient, HttpClientResponse } from "effect/http"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyConnection, ComfyError, ComfySchema } from "../../src/index.ts"
import { RpcMcp, TemplateTools } from "../../src/mcp/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { ApiWorkflow, Template } from "../../src/workflow/index.ts"
import { FakeComfyNode, hostThrough } from "../FakeComfyNode.ts"

const Env = ComfyClient.layerFromConnection.pipe(Layer.provideMerge(FakeComfyNode))

const fox = ComfySchema.TemplateSource.cases.Saved.make({ path: ComfySchema.WorkflowPath.make("portraits/fox.json") })

const connect = (templates: ReadonlyArray<TemplateTools.TemplateTool>, reserved: ReadonlyArray<string>) =>
  McpTest.makeClient(TemplateTools.layer(templates, { reserved }), { protocols: [McpProtocol.v2025_11_25] })

// ComfyUI's default workflow, taking its prompt and its steps by name. Both
// have values in the workflow, so the tool takes neither as required.
const draw: TemplateTools.TemplateTool = {
  name: "draw",
  source: ComfySchema.TemplateSource.cases.Inline.make({ workflow: Samples.txt2img }),
  settings: { params: { prompt: { input: "Positive.text" }, steps: { input: "3.steps" } } }
}

const PostedPrompt = Schema.Struct({ prompt: Schema.Record(Schema.String, ApiWorkflow.ApiNode) })

const PostedExtra = Schema.Struct({
  extra_data: Schema.Struct({ extra_pnginfo: Schema.Record(Schema.String, Schema.Unknown) })
})

// The inputs of a node in the last prompt queued.
const queuedInputs = (node: string) =>
  Effect.gen(function* () {
    const last = Array.last(yield* (yield* FakeComfy.Fake).posted("/prompt"))
    const { prompt } = yield* Effect.orDie(Schema.decodeUnknownEffect(PostedPrompt)(Option.getOrUndefined(last)))
    return prompt[node]?.inputs ?? {}
  })

// The text of a tool result's one content block.
const textOf = (result: McpSchema.CallToolResult) =>
  Effect.map(
    Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ text: Schema.String })]))(result.content),
    ([{ text }]) => text
  )

const parseWorkflowNotFound = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.toCodecJson(ComfyError.WorkflowNotFound))
)

const parseTemplateInvalid = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.toCodecJson(Template.TemplateInvalid))
)

const toJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

const tagPicker = (options: ReadonlyArray<string>) => ({
  name: "TagPicker",
  display_name: "Tag Picker",
  input: { required: {}, optional: { tags: ["COMBO", { options, multiselect: true }] } },
  output: ["IMAGE"]
})

// Serves extra `/object_info/{classType}` definitions beside FakeComfy's own.
const clientWithClasses = (extra: Ref.Ref<Readonly<Record<string, unknown>>>) =>
  Effect.gen(function* () {
    const { baseUrl } = yield* ComfyConnection.ComfyConnection
    const http = yield* HttpClient.HttpClient
    const withExtra = HttpClient.make((request) =>
      Effect.gen(function* () {
        const pathname = new URL(request.url).pathname
        if (request.method === "GET" && String.startsWith(pathname, "/api/object_info/")) {
          const classType = String.slice(pathname, "/api/object_info/".length)
          const definition = Record.get(yield* Ref.get(extra), classType)
          if (Option.isSome(definition)) {
            return HttpClientResponse.fromWeb(request, Response.json({ [classType]: definition.value }))
          }
        }
        return yield* http.execute(request)
      })
    )
    // A test moves the TestClock past `probeAfter` and the probe's own timeout
    // in one step, before the fake can answer a probe.
    return ComfyClient.layer({ baseUrl, probeAfter: false }).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, withExtra))
    )
  })

layer(Env)("TemplateTools names", (it) => {
  it.effect("says which name is empty: a reserved one, or a template's, by its source", () =>
    Effect.gen(function* () {
      const reserved = yield* connect([{ name: "fox", source: fox }], ["GetQueue", ""]).pipe(Effect.flip)
      assert.deepStrictEqual(reserved, new RpcMcp.DefinitionError({ problems: ["a reserved tool name is empty"] }))
      const unnamed = yield* connect([{ name: "", source: fox }], ["GetQueue"]).pipe(Effect.flip)
      assert.deepStrictEqual(
        unnamed,
        new RpcMcp.DefinitionError({
          problems: ["the template saved:portraits/fox.json has an empty name, and its tool is named after it"]
        })
      )
    }).pipe(Effect.scoped)
  )

  it.effect("fails with a DefinitionError for a template named like a reserved tool", () =>
    Effect.gen(function* () {
      const taken = yield* connect([{ name: "Get.Queue", source: fox }], ["Get_Queue"]).pipe(Effect.flip)
      assert.deepStrictEqual(
        taken,
        new RpcMcp.DefinitionError({ problems: ['"Get_Queue" and "Get.Queue" would both be the tool Get_Queue'] })
      )
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("TemplateTools calls", (it) => {
  it.effect("reads null for an input that can be left out as leaving it out, as its input schema allows", () =>
    Effect.gen(function* () {
      const session = yield* connect([draw], [])
      const result = yield* session.callTool({ name: "draw", arguments: { prompt: "a fox", steps: null } })
      assert.notStrictEqual(result.isError, true)
      assert.strictEqual((yield* queuedInputs("6"))["text"], "a fox")
      assert.strictEqual((yield* queuedInputs("3"))["steps"], 20)
    }).pipe(Effect.scoped)
  )

  it.effect("refuses an input it does not have by its name, and queues nothing", () =>
    Effect.gen(function* () {
      const session = yield* connect([draw], [])
      const { tools } = yield* session.listTools()
      assert.strictEqual(tools[0]?.inputSchema["additionalProperties"], false)
      const result = yield* session.callTool({ name: "draw", arguments: { prompt: "a fox", stesp: 30 } })
      assert.isTrue(result.isError)
      assert.include(Formatter.format(result.content), "stesp")
      assert.deepStrictEqual(yield* (yield* FakeComfy.Fake).posted("/prompt"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("sends the extra data of its template with each run", () =>
    Effect.gen(function* () {
      const inline = ComfySchema.TemplateSource.cases.Inline.make({ workflow: Samples.txt2imgEditor })
      const sent = Effect.fnUntraced(function* (tool: Partial<TemplateTools.TemplateTool>) {
        const session = yield* connect([{ ...draw, source: inline, ...tool }], [])
        yield* session.callTool({ name: "draw", arguments: { prompt: "a fox" } })
        const last = Array.last(yield* (yield* FakeComfy.Fake).posted("/prompt"))
        const posted = yield* Effect.orDie(Schema.decodeUnknownEffect(PostedExtra)(Option.getOrUndefined(last)))
        return Record.keys(posted.extra_data.extra_pnginfo)
      })
      assert.deepStrictEqual(yield* sent({}), ["workflow"])
      assert.deepStrictEqual(yield* sent({ extraData: { extra_pnginfo: {} } }), [])
    }).pipe(Effect.scoped)
  )

  it.effect("takes a choice the server did not list when the tool was made, and leaves its check to the run", () =>
    Effect.gen(function* () {
      const pick: TemplateTools.TemplateTool = {
        name: "pick",
        source: ComfySchema.TemplateSource.cases.Inline.make({ workflow: Samples.txt2img }),
        settings: { params: { model: { input: "4.ckpt_name" } } }
      }
      const session = yield* connect([pick], [])
      const { tools } = yield* session.listTools()
      // The choices the server listed, or another string.
      assert.deepStrictEqual(tools[0]?.inputSchema.properties, {
        model: {
          anyOf: [
            { type: "string", enum: ["sd_xl_base_1.0.safetensors", "v1-5-pruned-emaonly.safetensors"] },
            { type: "string" },
            { type: "null" }
          ]
        }
      })
      // As a model added after the layer was built would be. This server never
      // has it, so the run refuses it, as it would any choice it lacks.
      const result = yield* session.callTool({ name: "pick", arguments: { model: "flux1-dev.safetensors" } })
      assert.isTrue(result.isError)
      const error = yield* parseTemplateInvalid(yield* textOf(result))
      assert.deepStrictEqual(
        Array.map(error.problems, (problem) => Template.Problem.guards.UnknownChoice(problem) && problem.address),
        ["4.ckpt_name"]
      )
    }).pipe(Effect.scoped)
  )

  it.effect("describes its templates with the headers it sends with every call", () =>
    Effect.gen(function* () {
      // A client of a host over HTTP that sends no token of its own: the host
      // reads a token sent with each call from a small enough request. Over
      // WebSocket it wants the token on the connection.
      const connection = yield* ComfyConnection.ComfyConnection
      const host = yield* Layer.build(
        hostThrough(Layer.succeed(ComfyConnection.ComfyConnection, connection), { protocol: "http" })
      )
      const url = String.replace(yield* FakeComfy.hostUrl.pipe(Effect.provide(host)), /^ws/, "http")
      const Tokenless = ComfyClient.layerRemoteHttp({ url })
      const headers = Effect.succeed({ authorization: `Bearer ${Redacted.value(FakeComfy.token)}` })
      const session = yield* McpTest.makeClient(
        TemplateTools.layer([draw], { headers }).pipe(Layer.provide(Tokenless)),
        { protocols: [McpProtocol.v2025_11_25] }
      )
      const { tools } = yield* session.listTools()
      assert.deepStrictEqual(
        Array.map(tools, (tool) => tool.name),
        ["draw"]
      )
      const result = yield* session.callTool({ name: "draw", arguments: { prompt: "a fox" } })
      assert.notStrictEqual(result.isError, true)
    }).pipe(Effect.scoped)
  )

  it.effect("returns a declared error as an error result carrying the whole error", () =>
    Effect.gen(function* () {
      const saved = ComfySchema.TemplateSource.cases.Saved.make({ path: ComfySchema.WorkflowPath.make("txt2img.json") })
      const session = yield* connect([{ name: "saved", source: saved }], [])
      // Deleted in the editor while the MCP server runs.
      yield* (yield* ComfyClient.ComfyClient)("DeleteWorkflow", { path: ComfySchema.WorkflowPath.make("txt2img.json") })
      const result = yield* session.callTool({ name: "saved", arguments: {} })
      assert.isTrue(result.isError)
      const error = yield* parseWorkflowNotFound(yield* textOf(result))
      assert.strictEqual(error.path, "txt2img.json")
    }).pipe(Effect.scoped)
  )

  it.effect("emits no `not` schema for an empty Combo and accepts a string", () =>
    Effect.gen(function* () {
      const classes = yield* Ref.make<Readonly<Record<string, unknown>>>({
        EmptyFolder: {
          name: "EmptyFolder",
          display_name: "Empty Folder",
          input: { required: {}, optional: { model: ["COMBO", { options: [] }] } },
          output: ["IMAGE"]
        }
      })
      const clientLayer = yield* clientWithClasses(classes)
      const tool: TemplateTools.TemplateTool = {
        name: "empty_combo",
        source: ComfySchema.TemplateSource.cases.Inline.make({
          workflow: {
            "1": { class_type: "EmptyFolder", inputs: {} },
            "9": { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "ComfyUI" } }
          }
        }),
        settings: { params: { model: { input: "1.model" } } }
      }
      const session = yield* McpTest.makeClient(TemplateTools.layer([tool]).pipe(Layer.provide(clientLayer)), {
        protocols: [McpProtocol.v2025_11_25]
      })
      const { tools } = yield* session.listTools()
      const schemaJson = yield* toJson(tools[0]?.inputSchema)
      assert.isFalse(String.includes(schemaJson, '"not"'))
      assert.deepStrictEqual(tools[0]?.inputSchema.properties, {
        model: { anyOf: [{ type: "string" }, { type: "null" }] }
      })
      // Accepted by the tool's schema and handed off to RunTemplate.
      const result = yield* session.callTool({ name: "empty_combo", arguments: { model: "fresh.safetensors" } })
      assert.isTrue(result.isError)
      const error = yield* parseTemplateInvalid(yield* textOf(result))
      assert.deepStrictEqual(
        Array.map(error.problems, (problem) => Template.Problem.guards.UnknownChoice(problem) && problem.address),
        ["1.model"]
      )
    }).pipe(Effect.scoped)
  )

  it.effect("accepts an array of choices for a MultiCombo, including choices added after startup", () =>
    Effect.gen(function* () {
      const classes = yield* Ref.make<Readonly<Record<string, unknown>>>({
        TagPicker: tagPicker(["red", "blue"])
      })
      const clientLayer = yield* clientWithClasses(classes)
      const tool: TemplateTools.TemplateTool = {
        name: "tagger",
        source: ComfySchema.TemplateSource.cases.Inline.make({
          workflow: {
            "1": { class_type: "TagPicker", inputs: {} },
            "9": { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "ComfyUI" } }
          }
        }),
        settings: { params: { tags: { input: "1.tags" } } }
      }
      const session = yield* McpTest.makeClient(TemplateTools.layer([tool]).pipe(Layer.provide(clientLayer)), {
        protocols: [McpProtocol.v2025_11_25]
      })
      const { tools } = yield* session.listTools()
      assert.isFalse(String.includes(yield* toJson(tools[0]?.inputSchema), '"not"'))

      const initial = yield* session.callTool({ name: "tagger", arguments: { tags: ["red", "blue"] } })
      assert.notStrictEqual(initial.isError, true)
      assert.deepStrictEqual((yield* queuedInputs("1"))["tags"], { __value__: ["red", "blue"] })

      // A choice added on the server after the MCP server started passes the
      // tool's schema and succeeds once the server's cached definition expires.
      yield* Ref.set(classes, { TagPicker: tagPicker(["red", "blue", "green"]) })
      yield* TestClock.adjust("2 minutes")
      const added = yield* session.callTool({ name: "tagger", arguments: { tags: ["red", "green"] } })
      assert.notStrictEqual(added.isError, true)
      assert.deepStrictEqual((yield* queuedInputs("1"))["tags"], { __value__: ["red", "green"] })
    }).pipe(Effect.scoped)
  )

  it.effect("accepts numeric Combo choices and widened numbers", () =>
    Effect.gen(function* () {
      const classes = yield* Ref.make<Readonly<Record<string, unknown>>>({
        BatchSize: {
          name: "BatchSize",
          display_name: "Batch Size",
          input: { required: { size: [[1, 2, 4], { default: 1 }] }, optional: {} },
          output: ["IMAGE"]
        }
      })
      const clientLayer = yield* clientWithClasses(classes)
      const tool: TemplateTools.TemplateTool = {
        name: "batch",
        source: ComfySchema.TemplateSource.cases.Inline.make({
          workflow: {
            "1": { class_type: "BatchSize", inputs: { size: 1 } },
            "9": { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "ComfyUI" } }
          }
        }),
        settings: { params: { size: { input: "1.size" } } }
      }
      const session = yield* McpTest.makeClient(TemplateTools.layer([tool]).pipe(Layer.provide(clientLayer)), {
        protocols: [McpProtocol.v2025_11_25]
      })
      const { tools } = yield* session.listTools()
      assert.deepStrictEqual(tools[0]?.inputSchema.properties, {
        size: {
          anyOf: [{ type: "number", enum: [1, 2, 4] }, { type: "number" }, { type: "null" }]
        }
      })
      const ok = yield* session.callTool({ name: "batch", arguments: { size: 2 } })
      assert.notStrictEqual(ok.isError, true)
      assert.strictEqual((yield* queuedInputs("1"))["size"], 2)

      const unlisted = yield* session.callTool({ name: "batch", arguments: { size: 8 } })
      assert.isTrue(unlisted.isError)
      const error = yield* parseTemplateInvalid(yield* textOf(unlisted))
      assert.deepStrictEqual(
        Array.map(error.problems, (problem) => Template.Problem.guards.UnknownChoice(problem) && problem.address),
        ["1.size"]
      )
    }).pipe(Effect.scoped)
  )

  it.effect("does not evaluate headers when no templates are given", () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make(0)
      const headers = Effect.as(
        Ref.update(calls, (count) => count + 1),
        {}
      )
      const session = yield* McpTest.makeClient(TemplateTools.layer([], { headers }), {
        protocols: [McpProtocol.v2025_11_25]
      })
      const { tools } = yield* session.listTools()
      assert.deepStrictEqual(tools, [])
      assert.strictEqual(yield* Ref.get(calls), 0)
    }).pipe(Effect.scoped)
  )

  it.effect("preserves call-time context when evaluating custom headers", () =>
    Effect.gen(function* () {
      const sawRequestContext = yield* Ref.make<ReadonlyArray<boolean>>([])
      const headers = Effect.gen(function* () {
        const request = yield* Effect.serviceOption(McpSchema.McpRequestContext)
        yield* Ref.update(sawRequestContext, (all) => [...all, Option.isSome(request)])
        return {}
      })
      const session = yield* McpTest.makeClient(TemplateTools.layer([draw], { headers }), {
        protocols: [McpProtocol.v2025_11_25]
      })
      const result = yield* session.callTool({ name: "draw", arguments: { prompt: "a fox" } })
      assert.notStrictEqual(result.isError, true)
      // Once during layer build (no request context), once during the tool call (with request context).
      assert.deepStrictEqual(yield* Ref.get(sawRequestContext), [false, true])
    }).pipe(Effect.scoped)
  )

  it.effect("attaches only the kinds of picture that model providers take", () =>
    Effect.gen(function* () {
      const file: ComfySchema.ImageRef = { filename: "drawing.svg", subfolder: "", type: "output" }
      const drawing = { file, bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>') }
      const comfy = FakeComfy.layerClientWith({
        onPrompt: () =>
          Effect.succeed(
            FakeComfy.Outcome.cases.Succeed.make({
              outputs: { "9": { images: [file, FakeComfy.outputImage] } },
              files: [drawing]
            })
          )
      })
      // Fresh, or `Env`'s fake, built already, answers in its place.
      const session = yield* McpTest.makeClient(TemplateTools.layer([draw]).pipe(Layer.provide(Layer.fresh(comfy))), {
        protocols: [McpProtocol.v2025_11_25]
      })
      const { content } = yield* session.callTool({ name: "draw", arguments: { prompt: "a fox" } })
      assert.deepStrictEqual(
        Array.map(
          Array.filter(content, (block) => block.type === "image"),
          ({ mimeType }) => mimeType
        ),
        ["image/png"]
      )
    }).pipe(Effect.scoped)
  )

  it.effect("attaches saved output images as MCP ImageContent blocks alongside structuredContent by default", () =>
    Effect.gen(function* () {
      const session = yield* connect([draw], [])
      const result = yield* session.callTool({ name: "draw", arguments: { prompt: "a fox" } })
      assert.notStrictEqual(result.isError, true)
      assert.isDefined(result.structuredContent)
      const imageBlocks = Array.filter(result.content, (block) => block.type === "image")
      assert.strictEqual(imageBlocks.length, 1)
      const [img] = imageBlocks
      if (img?.type === "image") {
        assert.strictEqual(img.mimeType, "image/png")
        assert.isTrue(Bytes.Equivalence(img.data, FakeComfy.imageBytes))
      }

      const withoutImages = yield* McpTest.makeClient(TemplateTools.layer([draw], { includeImages: false }), {
        protocols: [McpProtocol.v2025_11_25]
      })
      const plain = yield* withoutImages.callTool({ name: "draw", arguments: { prompt: "a fox" } })
      assert.deepStrictEqual(
        Array.filter(plain.content, (block) => block.type === "image"),
        []
      )
    }).pipe(Effect.scoped)
  )

  it.effect(
    "accepts inline base64 uploads on upload-capable inputs and forwards them through RunTemplate.uploads",
    () =>
      Effect.gen(function* () {
        const upscaleTool: TemplateTools.TemplateTool = {
          name: "upscale_img",
          source: ComfySchema.TemplateSource.cases.Inline.make({ workflow: Samples.upscale }),
          settings: { params: { image: { input: "1.image" } } }
        }
        const session = yield* connect([upscaleTool], [])
        const { tools } = yield* session.listTools()
        assert.strictEqual(tools[0]?.name, "upscale_img")
        assert.include(yield* toJson(tools[0]?.inputSchema.properties), '"filename"')
        assert.include(yield* toJson(tools[0]?.inputSchema.properties), '"bytes"')

        const base64 = yield* Schema.encodeEffect(Schema.toCodecJson(Schema.Uint8Array))(FakeComfy.imageBytes)
        const result = yield* session.callTool({
          name: "upscale_img",
          arguments: { image: { filename: "inline-cat.png", bytes: base64 } }
        })
        assert.notStrictEqual(result.isError, true)
        assert.strictEqual((yield* queuedInputs("1"))["image"], "inline-cat.png")
      }).pipe(Effect.scoped)
  )
})
