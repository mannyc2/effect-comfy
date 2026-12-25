// @name team.ts
// @beside guides/share-one-comfyui/host
// @env COMFY_HOST_TOKEN a-long-secret
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { Comfy } from "./comfy.ts"
import { picture } from "./workflow.ts"

const making = Effect.fn(function* (who: string, text: string) {
  const comfy = yield* ComfyClient.ComfyClient
  const run = comfy("Run", { workflow: picture(text) })
  yield* ComfySchema.outputsOf(run)
  yield* Console.log(who, "has", text)
})

const mia = Effect.forEach(
  ["a field of red flowers", "a cherry blossom"],
  (text) => making("Mia", text)
)
const noah = making("Noah", "a lighthouse in a storm")

const program = Effect.all([mia, Effect.delay(noah, "1 second")], {
  concurrency: "unbounded"
})

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)
