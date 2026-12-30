import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Layer, Option, Predicate, Record, Result, Schema, Stream } from "effect"
import { Chat, LanguageModel, Model, Tool, Toolkit } from "effect/ai"
import { ComfyLanguageModel } from "../src/index.ts"
import { FakeComfy } from "../src/testing/index.ts"
import type { ApiWorkflow } from "../src/workflow/index.ts"

const inputOf = (workflow: ApiWorkflow.ApiWorkflow, node: string, key: string): unknown => {
  const entry = Option.getOrUndefined(Record.get(workflow, node))
  if (!Predicate.isObject(entry)) {
    return undefined
  }
  const inputs = Option.getOrUndefined(Record.get(entry, "inputs"))
  return Predicate.isObject(inputs) ? Option.getOrUndefined(Record.get(inputs, key)) : undefined
}

const withLayer =
  <ROut, ELayer, RIn>(layer: Layer.Layer<ROut, ELayer, RIn>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.scoped(Effect.flatMap(Layer.build(layer), (services) => Effect.provide(effect, services)))

describe("ComfyLanguageModel", () => {
  it.effect("sends system prompt, user prompt, and config to TextGenerateV2 and reads text and thinking", () =>
    Effect.gen(function* () {
      const seen: Array<ApiWorkflow.ApiWorkflow> = []
      const comfy = FakeComfy.layerClientWith({
        onPrompt: ({ workflow }) => {
          seen.push(workflow)
          return Effect.succeed(
            FakeComfy.Outcome.cases.Succeed.make({
              outputs: {
                text: { text: ["A sunlit brick street with two shopkeepers shaking hands."] },
                thinking: { text: ["Keep both figures clearly framed."] }
              }
            })
          )
        }
      })

      const response = yield* LanguageModel.generateText({
        prompt: [
          { role: "system", content: "Write one cohesive paragraph." },
          { role: "user", content: "two shopkeepers shaking hands" }
        ]
      }).pipe(
        withLayer(
          Layer.provide(
            ComfyLanguageModel.model("qwen3vl_4b_fp8_scaled.safetensors", {
              type: "krea2",
              thinking: true,
              maxLength: 2048,
              temperature: 0.9,
              presencePenalty: 1.5,
              seed: 42
            }),
            comfy
          )
        )
      )

      assert.strictEqual(response.text, "A sunlit brick street with two shopkeepers shaking hands.")
      assert.strictEqual(response.reasoningText, "Keep both figures clearly framed.")
      const sent = Option.getOrThrow(Array.head(seen))
      assert.strictEqual(inputOf(sent, "load", "clip_name"), "qwen3vl_4b_fp8_scaled.safetensors")
      assert.strictEqual(inputOf(sent, "load", "type"), "krea2")
      assert.strictEqual(inputOf(sent, "write", "system_prompt"), "Write one cohesive paragraph.")
      assert.strictEqual(inputOf(sent, "write", "prompt"), "two shopkeepers shaking hands")
      assert.strictEqual(inputOf(sent, "write", "thinking"), true)
      assert.strictEqual(inputOf(sent, "write", "max_length"), 2048)
      assert.strictEqual(inputOf(sent, "write", "sampling_mode.temperature"), 0.9)
      assert.strictEqual(inputOf(sent, "write", "sampling_mode.presence_penalty"), 1.5)
      assert.strictEqual(inputOf(sent, "write", "sampling_mode.seed"), 42)
    })
  )

  it.effect("omits system_prompt when no system message is given and supports samplingMode off", () =>
    Effect.gen(function* () {
      const seen: Array<ApiWorkflow.ApiWorkflow> = []
      const comfy = FakeComfy.layerClientWith({
        onPrompt: ({ workflow }) => {
          seen.push(workflow)
          return Effect.succeed(
            FakeComfy.Outcome.cases.Succeed.make({ outputs: { text: { text: ["A quiet harbor."] } } })
          )
        }
      })

      const { text } = yield* LanguageModel.generateText({ prompt: "a quiet harbor" }).pipe(
        withLayer(
          Layer.provide(ComfyLanguageModel.model("encoder.safetensors", { type: "flux3", samplingMode: "off" }), comfy)
        )
      )

      assert.strictEqual(text, "A quiet harbor.")
      const sent = Option.getOrThrow(Array.head(seen))
      assert.isUndefined(inputOf(sent, "write", "system_prompt"))
      assert.strictEqual(inputOf(sent, "write", "sampling_mode"), "off")
      assert.isUndefined(inputOf(sent, "write", "sampling_mode.seed"))
    })
  )

  it.effect("carries multi-turn Chat history as a transcript and exposes Model.ModelName", () =>
    Effect.gen(function* () {
      const seen: Array<string> = []
      const replies = ["A wooden pier at noon.", "A wooden pier at midnight."]
      const comfy = FakeComfy.layerClientWith({
        onPrompt: ({ workflow }) => {
          const prompt = String(inputOf(workflow, "write", "prompt"))
          const index = seen.push(prompt) - 1
          return Effect.succeed(
            FakeComfy.Outcome.cases.Succeed.make({
              outputs: { text: { text: [Option.getOrElse(Array.get(replies, index), () => "")] } }
            })
          )
        }
      })

      const [name, second] = yield* Effect.gen(function* () {
        const modelName = yield* Model.ModelName
        const chat = yield* Chat.fromPrompt([{ role: "system", content: "Be concise." }])
        yield* chat.generateText({ prompt: "a wooden pier" })
        const followUp = yield* chat.generateText({ prompt: "make it midnight" })
        return [modelName, followUp.text] as const
      }).pipe(
        withLayer(Layer.provide(ComfyLanguageModel.model("qwen3.5_9b.safetensors", { type: "moss_image" }), comfy))
      )

      assert.strictEqual(name, "qwen3.5_9b.safetensors")
      assert.strictEqual(second, "A wooden pier at midnight.")
      assert.strictEqual(seen[0], "a wooden pier")
      assert.strictEqual(seen[1], "User: a wooden pier\n\nYou: A wooden pier at noon.\n\nUser: make it midnight")
    })
  )

  it.effect("streams text and reasoning deltas through streamText", () =>
    Effect.gen(function* () {
      const comfy = FakeComfy.layerClientWith({
        onPrompt: () =>
          Effect.succeed(
            FakeComfy.Outcome.cases.Succeed.make({
              outputs: { text: { text: ["Line one", "Line two"] }, thinking: { text: ["Check framing."] } }
            })
          )
      })

      const parts = yield* Stream.runCollect(LanguageModel.streamText({ prompt: "a lantern" })).pipe(
        withLayer(Layer.provide(ComfyLanguageModel.model("encoder.safetensors", { type: "krea2" }), comfy))
      )

      const textDeltas = Array.filterMap(parts, (part) =>
        part.type === "text-delta" ? Result.succeed(part.delta) : Result.failVoid
      )
      const reasoningDeltas = Array.filterMap(parts, (part) =>
        part.type === "reasoning-delta" ? Result.succeed(part.delta) : Result.failVoid
      )
      assert.deepStrictEqual(textDeltas, ["Line one\nLine two"])
      assert.deepStrictEqual(reasoningDeltas, ["Check framing."])
    })
  )

  it.effect("refuses tools, JSON schemas, and image parts before calling ComfyUI", () =>
    Effect.gen(function* () {
      let called = 0
      const comfy = FakeComfy.layerClientWith({
        onPrompt: () => {
          called++
          return Effect.succeed(FakeComfy.Outcome.cases.Succeed.make({ outputs: {} }))
        }
      })
      const model = ComfyLanguageModel.model("encoder.safetensors", { type: "krea2" })

      const toolkit = Toolkit.make(Tool.make("draw", { parameters: Schema.Struct({ x: Schema.Finite }) }))
      const provided = Layer.provide(model, comfy)
      const toolError = yield* Effect.flip(
        LanguageModel.generateText({ prompt: "hi", toolkit, toolChoice: "auto" }).pipe(
          withLayer(Layer.merge(toolkit.toLayer({ draw: () => Effect.void }), provided))
        )
      )
      const schemaError = yield* Effect.flip(
        LanguageModel.generateObject({ prompt: "hi", schema: Schema.Struct({ text: Schema.String }) }).pipe(
          withLayer(provided)
        )
      )
      const imageError = yield* Effect.flip(
        LanguageModel.generateText({
          prompt: [
            {
              role: "user",
              content: [{ type: "file", mediaType: "image/png", data: new Uint8Array([1, 2, 3]) }]
            }
          ]
        }).pipe(withLayer(provided))
      )

      assert.strictEqual(called, 0)
      assert.isTrue(Predicate.isTagged(toolError.reason, "InvalidUserInputError"))
      assert.isTrue(Predicate.isTagged(schemaError.reason, "InvalidUserInputError"))
      assert.isTrue(Predicate.isTagged(imageError.reason, "InvalidUserInputError"))
      assert.isFalse(toolError.isRetryable)
    })
  )

  it.effect("maps validation errors to non-retryable InvalidRequestError and run failures to retryable errors", () =>
    Effect.gen(function* () {
      const validationFailure = FakeComfy.layerClientWith({
        onPrompt: () =>
          Effect.succeed(
            FakeComfy.Outcome.cases.Reject.make({
              errorType: "invalid_prompt",
              message: "Missing CLIP file"
            })
          )
      })
      const runFailure = FakeComfy.layerClientWith({
        onPrompt: () =>
          Effect.succeed(
            FakeComfy.Outcome.cases.Fail.make({
              nodeId: "write",
              exceptionType: "torch.OutOfMemoryError",
              message: "Out of memory"
            })
          )
      })
      const model = ComfyLanguageModel.model("missing.safetensors", { type: "krea2" })

      const invalid = yield* Effect.flip(
        LanguageModel.generateText({ prompt: "a cat" }).pipe(withLayer(Layer.provide(model, validationFailure)))
      )
      const crashed = yield* Effect.flip(
        LanguageModel.generateText({ prompt: "a cat" }).pipe(withLayer(Layer.provide(model, runFailure)))
      )

      assert.isTrue(Predicate.isTagged(invalid.reason, "InvalidRequestError"))
      assert.isFalse(invalid.isRetryable)
      assert.isTrue(Predicate.isTagged(crashed.reason, "InternalProviderError"))
      assert.isTrue(crashed.isRetryable)
    })
  )
})
