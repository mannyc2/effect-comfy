// @name follow.ts
// @graph
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect, Stream } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { Comfy } from "./comfy.ts"
import { picture } from "./workflow.ts"

const workflow = picture("palm trees on an island")

const tell = ComfySchema.RunEvent.matchOrElse(
  {
    Queued: ({ queueNumber }) => Console.log("number", queueNumber),
    Executing: ({ nodeId }) => Console.log("node", nodeId),
    Progress: ({ max, value }) => Console.log(value, "of", max),
    Succeeded: ({ outputs }) =>
      Console.log(ComfySchema.imagesOf(outputs)[0]?.filename)
  },
  () => Effect.void
)

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  yield* comfy("Run", { workflow }).pipe(
    Stream.runForEach((event) => tell(event))
  )
})

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)
