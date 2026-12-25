// @name stop.ts
// @talk looks
import { NodeRuntime } from "@effect/platform-node"
import { Array, Console, Effect } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { Comfy } from "./comfy.ts"
import { picture } from "./workflow.ts"

const texts = ["a rainbow over the mountains", "a cactus at dusk"]

const making = Effect.fn(
  function* (text: string) {
    const comfy = yield* ComfyClient.ComfyClient
    const workflow = picture(text)
    yield* ComfySchema.outputsOf(comfy("Run", { workflow }))
    yield* Console.log("made", text)
  },
  (run, text) =>
    Effect.catchTag(run, ["RunInterrupted", "PromptNotFound"], () =>
      Console.error("stopped", text)
    )
)

const stopAll = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const { pending, running } = yield* comfy("GetQueue")
  yield* comfy("CancelQueued", {
    promptIds: Array.map(pending, ({ promptId }) => promptId)
  })
  for (const { promptId } of running) {
    yield* comfy("Interrupt", { promptId })
  }
})

const program = Effect.all(
  [
    Effect.forEach(texts, (text) => making(text), {
      concurrency: 2
    }),
    Effect.delay(stopAll, "2 seconds")
  ],
  { concurrency: "unbounded" }
)

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)
