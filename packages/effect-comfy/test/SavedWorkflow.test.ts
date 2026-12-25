import { assert, expectTypeOf, layer, test } from "@effect/vitest"
import { Effect, Stream } from "effect"
import { ComfyClient, SavedWorkflow } from "../src/index.ts"
import { FakeComfy } from "../src/testing/index.ts"

// What TypeScript is told of the fake's saved workflow, and of one that only this file has.
declare module "../src/index.ts" {
  interface SavedWorkflowInputs {
    "txt2img.json": { prompt: string; "KSampler.steps": number; "KSampler.sampler_name": "euler" | "ddim" }
    "made-up/other.json": { scale: number }
  }
}

const aPath: string = "somewhere/else.json"

const accepted = () => [
  SavedWorkflow.make("txt2img.json", { prompt: "a fox in snow", "KSampler.steps": 30 }),
  SavedWorkflow.make("txt2img.json", {}),
  SavedWorkflow.make("txt2img.json"),
  // By address, whatever the input is called.
  SavedWorkflow.make("txt2img.json", { "3.steps": 30, "12:5.text": "in a subgraph" }),
  // Nothing is known of the inputs of any other workflow.
  SavedWorkflow.make("not-known.json", { anything: true }),
  SavedWorkflow.make(aPath, { anything: true })
]

const refused = () => [
  // @ts-expect-error the workflow has no input called that
  SavedWorkflow.make("txt2img.json", { promt: "a fox in snow" }),
  // @ts-expect-error that is an input of another workflow
  SavedWorkflow.make("txt2img.json", { scale: 2 }),
  // @ts-expect-error steps is a number
  SavedWorkflow.make("txt2img.json", { "KSampler.steps": "30" }),
  // @ts-expect-error not one of the choices
  SavedWorkflow.make("txt2img.json", { "KSampler.sampler_name": "eular" })
]

test("takes the inputs a saved workflow has, and any where they are not known", () => {
  expectTypeOf<SavedWorkflow.Params<"made-up/other.json">["scale"]>().toEqualTypeOf<number | undefined>()
  expectTypeOf<SavedWorkflow.Params<"not-known.json">>().toEqualTypeOf<Readonly<Record<string, unknown>>>()
  expectTypeOf<SavedWorkflow.Path>().toEqualTypeOf<"txt2img.json" | "made-up/other.json" | (string & {})>()
  expectTypeOf<typeof accepted>().toBeFunction()
  expectTypeOf<typeof refused>().toBeFunction()
})

layer(FakeComfy.layerClient)((it) => {
  it.effect("runs a saved workflow with the values given, alone or beside the call's other fields", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const fake = yield* FakeComfy.Fake
      const fox = SavedWorkflow.make("txt2img.json", { prompt: "a fox in snow", "3.steps": 30 })
      yield* Stream.runDrain(comfy("RunTemplate", fox))
      yield* Stream.runDrain(comfy("RunTemplate", { ...fox, randomizeSeeds: true }))
      const queued = yield* fake.submittedWorkflows
      assert.lengthOf(queued, 2)
      for (const workflow of queued) {
        assert.nestedPropertyVal(workflow, "6.inputs.text", "a fox in snow")
        assert.nestedPropertyVal(workflow, "3.inputs.steps", 30)
      }
    })
  )
})
