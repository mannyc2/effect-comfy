import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Record } from "effect"
import { ComfyClient } from "effect-comfy"
import { portrait, program } from "../src/03-build-a-workflow.ts"
import { generateNodes } from "../src/codegen.ts"
import { FakeComfyLive } from "./fake.ts"
import { queuedWorkflows } from "./queued.ts"

const Env = ComfyClient.layerFromConnection.pipe(Layer.provideMerge(FakeComfyLive))

const classTypes = (workflow: ReturnType<typeof portrait>) =>
  Array.map(Record.values(workflow), (node) => node.class_type)

layer(Env, { buildPerTest: true })("03-build-a-workflow", (it) => {
  it.effect("builds an API-format workflow, with defaults filled in and links as [node, slot]", () =>
    Effect.sync(() => {
      const workflow = portrait({ checkpoint: "model.safetensors", prompt: "a fox", seed: 1 })
      assert.deepStrictEqual(classTypes(workflow), [
        "CheckpointLoaderSimple",
        "CLIPTextEncode",
        "CLIPTextEncode",
        "EmptyLatentImage",
        "KSampler",
        "VAEDecode",
        "SaveImage"
      ])
      assert.deepStrictEqual(workflow["2"], {
        class_type: "CLIPTextEncode",
        inputs: { text: "a fox", clip: ["1", 1] },
        _meta: { title: "Positive" }
      })
      assert.strictEqual(workflow["4"]?.inputs["width"], 512)
    })
  )

  it.effect("adds the upscale only when asked", () =>
    Effect.sync(() => {
      const workflow = portrait({ checkpoint: "model.safetensors", prompt: "a fox", seed: 1, upscale: 2 })
      assert.include(classTypes(workflow), "ImageScaleBy")
    })
  )

  it.effect("checks the workflow with the server, then runs it", () =>
    Effect.gen(function* () {
      yield* program
      const [queued] = yield* queuedWorkflows
      assert.strictEqual(queued?.["1"]?.inputs["ckpt_name"], "sd_xl_base_1.0.safetensors")
    })
  )

  // `nodes.ts` is what codegen.ts writes for the fake ComfyUI. If
  // effect-comfy's generator changes, this fails until `vitest -u` rewrites it.
  it.effect("nodes.ts is what codegen.ts writes today", ({ expect }) =>
    Effect.gen(function* () {
      const { source } = yield* generateNodes
      yield* Effect.promise(() => expect(source).toMatchFileSnapshot("../src/nodes.ts"))
    })
  )
})
