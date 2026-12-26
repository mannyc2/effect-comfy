/** What the fake remembers of the prompts it ran, as ComfyUI keeps the outputs of its nodes. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Stream } from "effect"
import { ComfyClient, ComfySchema } from "../../../src/index.ts"
import { FakeComfy, Samples } from "../../../src/testing/index.ts"

const isSampling = (event: ComfySchema.RunEvent) => ComfySchema.RunEvent.guards.Executing(event) && event.nodeId === "3"

// Whether ComfyUI sampled the picture, or had it cached.
const samples = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const events = yield* Stream.runCollect(comfy("Run", { workflow: Samples.txt2img }))
  return Array.some(events, (event) => isSampling(event))
})

layer(FakeComfy.layerClient, { buildPerTest: true })("a workflow that runs again", (it) => {
  it.effect.each<readonly [when: string, runsAgain: boolean, freed?: { readonly freeMemory?: boolean }]>([
    ["is cached", false],
    ["runs whole once the memory is freed", true, {}],
    ["is cached when only the models were unloaded", false, { freeMemory: false }]
  ])("%s", ([, runsAgain, freed]) =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const first = yield* samples
      if (freed !== undefined) {
        yield* comfy("FreeMemory", freed)
      }
      const [second, third] = [yield* samples, yield* samples]
      assert.deepStrictEqual([first, second, third], [true, runsAgain, false])
    })
  )

  it.effect("runs whole when the memory was freed while it ran", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const fake = yield* FakeComfy.Fake
      const run = comfy("Run", { workflow: { "3": { class_type: "Busy", inputs: {} } } })
      yield* Stream.runForEach(run, (event) =>
        isSampling(event) ? Effect.andThen(comfy("FreeMemory", {}), fake.release) : Effect.void
      )
      assert.isTrue(Array.some(yield* Stream.runCollect(run), (event) => isSampling(event)))
      assert.isFalse(Array.some(yield* Stream.runCollect(run), (event) => isSampling(event)))
    })
  )
})
