// @name follow.ts
// @graph
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect, Stream } from "effect"
import { ComfyClient } from "effect-comfy"
import { Comfy } from "./comfy.ts"
import { picture } from "./workflow.ts"

const workflow = picture("palm trees on an island")

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  yield* comfy("Run", { workflow }).pipe(
    Stream.runForEach(({ _tag: name }) => Console.log(name))
  )
})

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)
