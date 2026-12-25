// @name once.ts
// @away 127.0.0.1:8188 2000 2600
// @talk
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect, Stream } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { Comfy } from "./comfy.ts"
import { picture } from "./workflow.ts"

const workflow = picture("a rainbow over the mountains")

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  yield* comfy("Run", { workflow }).pipe(
    Stream.runForEach((event) =>
      ComfySchema.RunEvent.matchOrElse(
        event,
        {
          Progress: ({ max, value }) => Console.log(value, "of", max),
          Succeeded: ({ outputs }) =>
            Console.log(ComfySchema.imagesOf(outputs)[0]?.filename)
        },
        () => Effect.void
      )
    )
  )
})

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)
