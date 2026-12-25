// @beside guides/share-one-comfyui/limited
// @env COMFY_HOST_TOKEN a-long-secret
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { Comfy } from "./comfy.ts"
import { picture } from "./workflow.ts"

const making = Effect.fn(
  function* (text: string) {
    const comfy = yield* ComfyClient.ComfyClient
    const workflow = picture(text)
    yield* ComfySchema.outputsOf(comfy("Run", { workflow }))
    yield* Console.log("made", text)
  },
  (run, text) =>
    Effect.catchTag(run, "ComfyRequestError", (error) =>
      Console.error(error.status, error.message, "for", text)
    )
)

const program = Effect.forEach(
  ["a field of red flowers", "a rainbow", "a cherry blossom"],
  (text) => making(text)
)

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)
