import { assert, layer } from "@effect/vitest"
import { Effect, Schema, String } from "effect"
import { ComfyError, ComfySchema } from "../src/index.ts"
import { badWorkflow, client, Env, generatedId, promptId, sentBodies, workflow } from "./ComfyRpcEnv.ts"

layer(Env, { buildPerTest: true })("ComfyRpcs", (it) => {
  it.effect("calls ComfyUI through the in-process client", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const stats = yield* comfy("GetSystemStats", undefined)
      assert.strictEqual(stats.devices[0]?.type, "cuda")
      const queued = yield* comfy("QueuePrompt", { workflow })
      assert.deepStrictEqual(queued, { promptId: generatedId, number: 0 })
      const rejected = yield* comfy("QueuePrompt", { workflow: badWorkflow }).pipe(Effect.flip)
      assert.instanceOf(rejected, ComfyError.PromptValidationError)
    }).pipe(Effect.scoped)
  )

  it.effect("queues under the caller's prompt id and accepts only lowercase UUIDs", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      assert.deepStrictEqual(yield* comfy("QueuePrompt", { workflow, promptId }), { promptId, number: 0 })
      assert.isFalse(Schema.is(ComfySchema.NewPromptId)(String.toUpperCase(promptId)))
      assert.isFalse(Schema.is(ComfySchema.NewPromptId)("abc-123"))
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("QueuePrompt retries", (it) => {
  it.effect("does not post again when ComfyUI queued the prompt before the connection failed", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const queued = yield* comfy("QueuePrompt", { workflow: { "1": { class_type: "DropsReply" } }, promptId })
      assert.deepStrictEqual(queued, { promptId, number: 0 })
      assert.strictEqual((yield* sentBodies).length, 1)
    }).pipe(Effect.scoped)
  )

  it.effect("posts once more under the same id when the prompt never arrived", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const queued = yield* comfy("QueuePrompt", { workflow: { "1": { class_type: "DropsRequest" } } })
      assert.deepStrictEqual(queued, { promptId: generatedId, number: 0 })
      // The first request never reached ComfyUI; the second arrived under the same id.
      const bodies = yield* sentBodies
      assert.strictEqual(bodies.length, 1)
      assert.deepInclude(bodies[0], { prompt_id: generatedId })
    }).pipe(Effect.scoped)
  )
})
