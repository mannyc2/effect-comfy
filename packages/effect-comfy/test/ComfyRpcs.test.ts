import { assert, layer } from "@effect/vitest"
import { Array, Effect, Schema, String } from "effect"
import { type ComfyClient, ComfyError, ComfyRpcs, ComfySchema } from "../src/index.ts"
import { badWorkflow, client, Env, generatedId, promptId, sentBodies, workflow } from "./ComfyRpcEnv.ts"
import { inTime } from "./network.ts"

const decodeInterrupt = Schema.decodeUnknownEffect(Schema.toCodecJson(ComfyRpcs.Interrupt.payloadSchema))

layer(Env, { buildPerTest: true })("ComfyRpcs", (it) => {
  it.effect("calls ComfyUI through the in-process client", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const stats = yield* comfy("GetSystemStats", undefined)
      assert.strictEqual(stats.devices[0]?.type, "cuda")
      const queued = yield* comfy("QueuePrompt", { workflow })
      assert.deepStrictEqual(queued, { promptId: ComfySchema.PromptId.make(generatedId), queueNumber: 0 })
      const rejected = yield* comfy("QueuePrompt", { workflow: badWorkflow }).pipe(Effect.flip)
      assert.instanceOf(rejected, ComfyError.PromptValidationError)
    }).pipe(Effect.scoped)
  )

  it.effect("queues under the caller's prompt id, which must be a UUID as ComfyUI's validate_job_id takes it", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      assert.deepStrictEqual(yield* comfy("QueuePrompt", { workflow, promptId }), { promptId, queueNumber: 0 })
      const isNew = Schema.is(ComfySchema.NewPromptId)
      // `str(uuid.UUID(id)) == id`: lowercase and hyphenated, of any version and variant.
      const taken = [
        "00000000-0000-0000-0000-000000000000",
        "ffffffff-ffff-ffff-ffff-ffffffffffff",
        "12345678-9abc-0def-c123-456789abcdef",
        "12345678-9abc-fdef-7123-456789abcdef"
      ]
      assert.deepStrictEqual(
        Array.filter(taken, (id) => !isNew(id)),
        []
      )
      const refused = [
        String.toUpperCase(promptId),
        "abc-123",
        `{${promptId}}`,
        `urn:uuid:${promptId}`,
        String.replaceAll(promptId, "-", ""),
        `${promptId}\n`
      ]
      assert.deepStrictEqual(
        Array.filter(refused, (id) => isNew(id)),
        []
      )
    }).pipe(Effect.scoped)
  )

  it.effect("Interrupt names the prompt to stop, or says it stops any", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* decodeInterrupt({ promptId }), { promptId })
      assert.deepStrictEqual(yield* decodeInterrupt({ any: true }), { any: true })
      // The other field given as `undefined`, which a client sends as null.
      for (const target of [
        { promptId, any: undefined },
        { any: true, promptId: undefined }
      ] as const) {
        const sent = yield* Schema.encodeEffect(Schema.toCodecJson(ComfyRpcs.Interrupt.payloadSchema))(target)
        assert.deepStrictEqual(yield* decodeInterrupt(sent), target)
      }
      const refusal = (input: unknown) => Effect.map(Effect.flip(decodeInterrupt(input)), (error) => error.message)
      assert.include(yield* refusal({}), "Give promptId, or any to interrupt whatever runs")
      assert.include(yield* refusal({ any: false }), "Give promptId, or any to interrupt whatever runs")
      assert.include(yield* refusal({ promptId: undefined }), "Expected string")
      assert.include(yield* refusal({ promptId: null, any: null }), "Expected string")
      assert.include(yield* refusal({ promptId, any: true }), "Give either promptId or any, not both")
    })
  )

  it.effect("does not compile an Interrupt that leaves open what it stops", () =>
    Effect.sync(() => {
      const mistakes = [
        // @ts-expect-error nothing says what to stop
        (comfy: ComfyClient.ComfyClient["Service"]) => comfy("Interrupt", {}),
        // @ts-expect-error an id that is not there stops no prompt
        (comfy: ComfyClient.ComfyClient["Service"]) => comfy("Interrupt", { promptId: undefined }),
        (comfy: ComfyClient.ComfyClient["Service"], found: ComfySchema.PromptId | undefined) =>
          // @ts-expect-error the id may be missing
          comfy("Interrupt", { promptId: found }),
        (comfy: ComfyClient.ComfyClient["Service"], found: ComfySchema.PromptId | undefined) =>
          // @ts-expect-error the id may be there, next to any
          comfy("Interrupt", { promptId: found, any: true }),
        // @ts-expect-error one prompt or any, not both
        (comfy: ComfyClient.ComfyClient["Service"]) => comfy("Interrupt", { promptId, any: true })
      ]
      assert.lengthOf(mistakes, 5)
    })
  )
})

layer(Env, { buildPerTest: true })("QueuePrompt retries", (it) => {
  it.effect("does not post again when ComfyUI queued the prompt before the connection failed", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const queued = yield* comfy("QueuePrompt", {
        workflow: { "1": { class_type: "DropsReply", inputs: {} } },
        promptId
      })
      assert.deepStrictEqual(queued, { promptId, queueNumber: 0 })
      assert.strictEqual((yield* sentBodies).length, 1)
    }).pipe(Effect.scoped)
  )

  it.effect("posts once more under the same id when the prompt never arrived", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const queued = yield* inTime(
        comfy("QueuePrompt", { workflow: { "1": { class_type: "DropsRequest", inputs: {} } } })
      )
      assert.deepStrictEqual(queued, { promptId: ComfySchema.PromptId.make(generatedId), queueNumber: 0 })
      // The first request never reached ComfyUI; the second arrived under the same id.
      const bodies = yield* sentBodies
      assert.strictEqual(bodies.length, 1)
      assert.deepInclude(bodies[0], { prompt_id: generatedId })
    }).pipe(Effect.scoped)
  )
})
