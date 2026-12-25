import { assert, layer } from "@effect/vitest"
import { Effect, Stream } from "effect"
import { ComfyClient, ComfyError } from "../src/index.ts"
import { FakeComfy, Samples } from "../src/testing/index.ts"

layer(FakeComfy.layerClient, { buildPerTest: true })("a workflow as ComfyUI's editor saves it", (it) => {
  it.effect("is refused by Run and QueuePrompt, which say what to do, and nothing is sent", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const workflow = Samples.txt2imgEditor
      const refusals = yield* Effect.all([
        Effect.flip(Stream.runDrain(comfy("Run", { workflow }))),
        Effect.flip(comfy("QueuePrompt", { workflow }))
      ])
      for (const error of refusals) {
        assert.instanceOf(error, ComfyError.PromptValidationError)
        assert.strictEqual(error.errorType, "editor_format")
        assert.include(error.message, "RunTemplate")
      }
      assert.deepStrictEqual(yield* (yield* FakeComfy.Fake).posted("/prompt"), [])
    })
  )
})
