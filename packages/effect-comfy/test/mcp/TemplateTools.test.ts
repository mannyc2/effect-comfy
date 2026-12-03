import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option, Record, Redacted, Ref, Schema } from "effect"
import { type McpSchema, McpProtocol, McpTest } from "effect/ai"
import { ComfyClient, ComfyError, ComfySchema } from "../../src/index.ts"
import { RpcMcp, TemplateTools } from "../../src/mcp/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { ApiWorkflow, Template } from "../../src/workflow/index.ts"
import { FakeComfyNode } from "../FakeComfyNode.ts"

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

// The inputs of a node in the last prompt queued.
const queuedInputs = (node: string) =>
  Effect.gen(function* () {
    const { posts } = yield* FakeComfy.Fake
    const last = Array.findLast(yield* Ref.get(posts), (post) => post.path === "/prompt")
    const { prompt } = yield* Effect.orDie(
      Schema.decodeUnknownEffect(PostedPrompt)(Option.getOrUndefined(Option.map(last, (post) => post.body)))
    )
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

layer(Env, { buildPerTest: true })("TemplateTools inputs", (it) => {
  it.effect("gives a template with nothing to set an object input schema, as MCP requires", () =>
    Effect.gen(function* () {
      const empty = ComfySchema.TemplateSource.cases.Inline.make({ workflow: {} })
      const session = yield* connect([{ name: "nothing", source: empty }], [])
      const { tools } = yield* session.listTools()
      assert.deepStrictEqual(
        Array.map(tools, (tool) => [tool.name, tool.inputSchema.type]),
        [["nothing", "object"]]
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
      // A client of the fake's host that sends no token of its own.
      const Tokenless = ComfyClient.layerRemote({ url: yield* FakeComfy.hostUrl })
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
      yield* Ref.update((yield* FakeComfy.Fake).files, (files) => Record.remove(files, "workflows/txt2img.json"))
      const result = yield* session.callTool({ name: "saved", arguments: {} })
      assert.isTrue(result.isError)
      const error = yield* parseWorkflowNotFound(yield* textOf(result))
      assert.strictEqual(error.path, "txt2img.json")
    }).pipe(Effect.scoped)
  )
})
