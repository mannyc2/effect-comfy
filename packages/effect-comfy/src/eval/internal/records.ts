/** What steps tell the eval they run in. */
import { Context, Effect } from "effect"
import type { StepCall } from "../Step.ts"

/** Takes each step call as it ends well. An eval collects a cell's; elsewhere they go nowhere. */
export const OnStepCall = Context.Reference<(call: StepCall) => Effect.Effect<void>>(
  "effect-comfy/eval/internal/OnStepCall",
  { defaultValue: () => () => Effect.void }
)

/** Takes what `Step.annotate` says of the step that is running. */
export const OnAnnotation = Context.Reference<(name: string, value: string | number) => Effect.Effect<void>>(
  "effect-comfy/eval/internal/OnAnnotation",
  { defaultValue: () => () => Effect.void }
)
