import { assert, layer } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { McpProtocol, McpTest } from "effect/ai"
import { ComfyClient, ComfySchema } from "../../src/index.ts"
import { RpcMcp, TemplateTools } from "../../src/mcp/index.ts"
import { FakeComfyNode } from "../FakeComfyNode.ts"

const Env = ComfyClient.layerFromConnection.pipe(Layer.provideMerge(FakeComfyNode))

const fox = ComfySchema.TemplateSource.cases.Saved.make({ path: ComfySchema.WorkflowPath.make("portraits/fox.json") })

const connect = (templates: ReadonlyArray<TemplateTools.TemplateTool>, reserved: ReadonlyArray<string>) =>
  McpTest.makeClient(TemplateTools.layer(templates, { reserved }), { protocols: [McpProtocol.v2025_11_25] })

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
