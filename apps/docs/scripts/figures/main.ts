/** Writes what the figures of the home page show until someone runs them: `data/labs/<name>.json`. */
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import { Fonts } from "effect-comfy/draw"
import * as Gallery from "../gallery.ts"
import * as TypeScript from "../typescript.ts"
import { agent } from "./agent.ts"
import { cuts } from "./cuts.ts"
import { line } from "./line.ts"
import { links } from "./links.ts"
import * as Metrics from "../metrics.ts"
import { picturePage } from "./picture.ts"
import { pool } from "./pool.ts"
import { poster } from "./poster.ts"

NodeRuntime.runMain(
  Effect.all([line, pool, agent, cuts, links, poster, picturePage], { discard: true }).pipe(
    Effect.provide(
      Layer.mergeAll(Fonts.layer, Gallery.layer, Metrics.layer, TypeScript.layer).pipe(
        Layer.provideMerge(NodeServices.layer)
      )
    )
  )
)
