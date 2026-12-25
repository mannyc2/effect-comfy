// @beside guides/share-one-comfyui/limited
// @env COMFY_HOST_TOKEN a-long-secret
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect } from "effect"
import { ComfyClient } from "effect-comfy"
import { Comfy } from "./comfy.ts"
import { picture } from "./workflow.ts"

const queue = Effect.fn(
  function* (user: string, text: string) {
    const comfy = yield* ComfyClient.ComfyClient
    yield* comfy("QueuePrompt", { workflow: picture(text) }).pipe(
      ComfyClient.withHeaders({ "x-user": user })
    )
    yield* Console.log(user, "gets", text)
  },
  (queued, user) =>
    Effect.catchTag(queued, "ComfyRequestError", (error) =>
      Console.error(user, "has to wait:", error.message)
    )
)

const program = Effect.gen(function* () {
  yield* queue("Mia", "a field of red flowers")
  yield* queue("Mia", "a rainbow")
  yield* queue("Mia", "a cherry blossom")
  yield* queue("Noah", "a lighthouse in a storm")
})

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)
