/** Writes what the figures of the home page and the picture tool show at first: `data/labs/<name>.json`. */
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import { Fonts } from "effect-comfy/draw"
import * as Draw from "../../src/export/draw.ts"
import * as Gallery from "../gallery.ts"
import * as TypeScript from "../typescript.ts"
import { agent } from "./agent.ts"
import { cuts } from "./cuts.ts"
import * as Metrics from "../metrics.ts"
import { picturePage } from "./picture.ts"
import { pool } from "./pool.ts"

NodeRuntime.runMain(
  Effect.all([pool, agent, cuts, picturePage], { discard: true }).pipe(
    Effect.provide(
      Layer.mergeAll(Layer.provideMerge(Draw.layer, Fonts.layer), Gallery.layer, Metrics.layer, TypeScript.layer).pipe(
        Layer.provideMerge(NodeServices.layer)
      )
    )
  )
)
