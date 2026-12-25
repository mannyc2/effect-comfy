// @name once.ts
// @talk
// @fails
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { Comfy } from "./comfy.ts"
import { picture } from "./workflow.ts"

const workflow = picture("a rainbow over the mountains")

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const run = ComfySchema.outputsOf(comfy("Run", { workflow }))

  const outputs = yield* run.pipe(
    Effect.timeout("2500 millis"),
    Effect.tapErrorTag("TimeoutError", () =>
      Console.error("that takes too long")
    )
  )
  yield* Console.log(ComfySchema.imagesOf(outputs)[0]?.filename)
})

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)
