import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import { Fonts } from "effect-comfy/draw"
import * as TypeScript from "../typescript.ts"
import { picturePage } from "./picture.ts"
import { poster } from "./poster.ts"

NodeRuntime.runMain(
  Effect.all([picturePage, poster], { discard: true }).pipe(
    Effect.provide(Layer.mergeAll(Fonts.layer, TypeScript.layer).pipe(Layer.provideMerge(NodeServices.layer)))
  )
)
