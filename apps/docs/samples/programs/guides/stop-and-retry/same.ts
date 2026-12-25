// @name once.ts
// @talk
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { Comfy } from "./comfy.ts"
import { picture } from "./workflow.ts"

const workflow = picture("a rainbow over the mountains")

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const promptId = yield* ComfySchema.randomPromptId
  const run = ComfySchema.outputsOf(
    comfy("Run", { workflow, promptId })
  )

  const all = yield* Effect.all(
    [run, Effect.delay(run, "1 second")],
    { concurrency: "unbounded" }
  )
  for (const outputs of all) {
    yield* Console.log(ComfySchema.imagesOf(outputs)[0]?.filename)
  }
})

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)
