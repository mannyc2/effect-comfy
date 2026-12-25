// @name paint.ts
// @beside guides/share-one-comfyui/host
// @env COMFY_HOST_TOKEN a-guess
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { Comfy } from "./comfy.ts"
import { picture } from "./workflow.ts"

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const { devices } = yield* comfy("GetSystemStats")
  yield* Console.log("there is a", devices[0]?.name)

  const workflow = picture("a galaxy in a bottle on the beach")
  const outputs = yield* ComfySchema.outputsOf(
    comfy("Run", { workflow })
  )
  const [image] = ComfySchema.imagesOf(outputs)
  yield* Console.log("made", image?.filename)
}).pipe(
  Effect.catchTag("ComfyRequestError", (error) =>
    Console.error(error.status, error.message)
  )
)

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)
