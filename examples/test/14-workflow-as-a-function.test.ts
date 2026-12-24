import { assert, expectTypeOf, layer } from "@effect/vitest"
import { Array, Effect, Layer, Record, Schema } from "effect"
import { McpProtocol, McpTest } from "effect/ai"
import { ComfySchema } from "effect-comfy"
import { DryRun, Samples } from "effect-comfy/testing"
import { NodeSpec } from "effect-comfy/workflow"
import { portrait, tools } from "../src/14-workflow-as-a-function.ts"

// `DryRun` checks each workflow against the node classes, and gives an image
// for each node that saves one, under the node's own id.
const Env = Layer.unwrap(
  Effect.map(Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(Samples.objectInfo), (objectInfo) =>
    DryRun.layer({ objectInfo })
  )
)

const agent = McpTest.makeClient(tools, { protocols: [McpProtocol.v2025_11_25] })

layer(Env, { buildPerTest: true })("14-workflow-as-a-function", (it) => {
  it.effect("gives the images of each part of the workflow, by type", () =>
    Effect.gen(function* () {
      const small = yield* portrait({ prompt: "a fox" })
      expectTypeOf(small.images).toEqualTypeOf<ReadonlyArray<ComfySchema.ImageRef>>()
      assert.deepStrictEqual([small.images.length, small.larger.length], [1, 0])

      const both = yield* portrait({ prompt: "a fox", steps: 8, upscale: 2 })
      assert.deepStrictEqual([both.images.length, both.larger.length], [1, 1])
      assert.notDeepEqual(both.images, both.larger)
      const queued = yield* (yield* DryRun.DryRun).queued
      assert.strictEqual(queued.length, 2)
    })
  )

  it.effect("is a tool whose arguments are the function's input", () =>
    Effect.gen(function* () {
      const session = yield* agent
      const { tools: listed } = yield* session.listTools()
      assert.deepStrictEqual(
        Array.map(listed, (tool) => [tool.name, tool.description]),
        [["Portrait", "Paint a portrait from a description."]]
      )
      const result = yield* session.callTool({ name: "Portrait", arguments: { prompt: "a fox", upscale: 2 } })
      assert.isNotTrue(result.isError)
      const answer = yield* Schema.decodeUnknownEffect(
        Schema.Record(Schema.String, Schema.Array(ComfySchema.ImageRef))
      )(result.structuredContent)
      assert.deepStrictEqual(
        Record.map(answer, (images) => images.length),
        { images: 1, larger: 1 }
      )
    }).pipe(Effect.scoped)
  )

  it.effect("tells the agent what is wrong with its arguments, queueing nothing", () =>
    Effect.gen(function* () {
      const session = yield* agent
      const refused = yield* session.callTool({ name: "Portrait", arguments: { prompt: "a fox", steps: 0 } })
      assert.isTrue(refused.isError)
      const [content] = refused.content
      assert.include(content?.type === "text" ? content.text : "", '["steps"]')
      assert.deepStrictEqual(yield* (yield* DryRun.DryRun).queued, [])
    }).pipe(Effect.scoped)
  )
})
