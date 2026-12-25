// @name postcard.ts
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect } from "effect"
import { ComfyClient } from "effect-comfy"
import { Comfy } from "./comfy.ts"

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  for (const { path } of yield* comfy("ListWorkflows")) {
    yield* Console.log(path)
  }
})

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)
