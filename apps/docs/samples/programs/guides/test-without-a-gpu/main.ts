// @open paint.ts
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Effect, FileSystem } from "effect"
import { Comfy } from "./comfy.ts"
import { paint } from "./paint.ts"

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const bytes = yield* paint({
    text: "hot air balloons over a meadow",
    width: 1024,
    height: 1024
  })
  yield* fs.writeFile("balloons.png", bytes)
})

program.pipe(
  Effect.provide([Comfy, NodeServices.layer]),
  NodeRuntime.runMain
)
