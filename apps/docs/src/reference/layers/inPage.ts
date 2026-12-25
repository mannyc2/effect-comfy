/** Draws a plan where it is shown, with the text measured there. It loads when someone first changes the plan. */
import { Effect } from "effect"
import { Text } from "effect-diagram"
import { drawForms, type NameOf } from "./draw.ts"
import type { Plan } from "./plan.ts"

export const drawInPage = (plan: Plan, nameOf: NameOf) =>
  // oxlint-disable-next-line effecttsgo/strict-effect-provide -- this file loads by itself, long after the app has built its layers
  drawForms(plan, nameOf).pipe(Effect.provide(Text.layerCanvas), Effect.orDie)
