// @name follow.ts
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Effect, FileSystem, Predicate, Stream } from "effect"
import { ComfyClient } from "effect-comfy"
import { Comfy } from "./comfy.ts"
import { picture } from "./workflow.ts"

const workflow = picture("palm trees on an island")

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem
  yield* comfy("Run", { workflow, previews: true }).pipe(
    Stream.runForEach((event) =>
      Predicate.isTagged(event, "Preview")
        ? fs.writeFile("preview.jpg", event.image)
        : Effect.void
    )
  )
})

program.pipe(
  Effect.provide([Comfy, NodeServices.layer]),
  NodeRuntime.runMain
)
