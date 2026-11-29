import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option, Schema } from "effect"
import { ComfyClient } from "effect-comfy"
import { Template } from "effect-comfy/workflow"
import { describeWorkflow, runWorkflow } from "../src/02-run-a-saved-workflow.ts"
import { FakeComfyLive } from "./fake.ts"
import { lastQueuedInputs } from "./queued.ts"

const Env = ComfyClient.layerFromConnection.pipe(Layer.provideMerge(FakeComfyLive))

layer(Env, { buildPerTest: true })("02-run-a-saved-workflow", (it) => {
  it.effect("lists the inputs of a saved workflow, with the names its settings give them", () =>
    Effect.gen(function* () {
      const { parameters } = yield* describeWorkflow("txt2img.json")
      const prompt = Array.findFirst(parameters, (parameter) => Array.contains(parameter.names, "prompt"))
      assert.strictEqual(Option.getOrUndefined(prompt)?.address, "6.text")
    })
  )

  it.effect("runs it with values typed as text, read by each input's type", () =>
    Effect.gen(function* () {
      const outputs = yield* runWorkflow("txt2img.json", { prompt: "a fox", "KSampler.steps": "30" })
      assert.isTrue(Option.isSome(outputs))
      assert.strictEqual((yield* lastQueuedInputs("6"))["text"], "a fox")
      assert.strictEqual((yield* lastQueuedInputs("3"))["steps"], 30)
    })
  )

  it.effect("reports every problem with the values at once", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(runWorkflow("txt2img.json", { promt: "a fox", "KSampler.steps": "many" }))
      assert.instanceOf(error, Template.TemplateInvalid)
      assert.strictEqual(error.problems.length, 2)
    })
  )

  it.effect("refuses a path outside the workflows folder before sending anything", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(describeWorkflow("../secrets.json"))
      assert.isTrue(Schema.isSchemaError(error))
    })
  )
})
