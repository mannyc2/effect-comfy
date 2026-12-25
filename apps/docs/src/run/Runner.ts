/** Runs a workflow for a page. */
import { Context, Effect, Layer, Stream } from "effect"
import { Command } from "effect/ui"
import { chunk, type DidNotLoad } from "../app/chunk.ts"
import { once } from "../app/once.ts"
import { Heard, Plan, RunBroke } from "./Heard.ts"

export class Runner extends Context.Service<Runner, { readonly run: (plan: Plan) => Stream.Stream<Heard, RunBroke> }>()(
  "docs/Runner"
) {}

const unloaded = ({ _tag, message }: DidNotLoad) => new RunBroke({ type: _tag, message })

/** On the ComfyUI that the plan names, or else on one that the page plays itself. The code of each loads with its first run. */
const layerRunner = Layer.effect(
  Runner,
  Effect.gen(function* () {
    const played = yield* once(
      Effect.flatMap(
        chunk(() => import("./standIn.ts")),
        ({ start }) => start
      )
    )
    const real = yield* once(
      Effect.flatMap(
        chunk(() => import("./yours.ts")),
        ({ start }) => start
      )
    )
    return Runner.of({
      run: (plan) => {
        const { at } = plan
        return Stream.unwrap(
          Effect.mapError(
            at === null ? Effect.map(played, (run) => run(plan)) : Effect.map(real, (run) => run(plan, at)),
            (error) => unloaded(error)
          )
        )
      }
    })
  })
)

/** Runs a workflow, and hears what happens until it is through. Interrupted, it cancels the run. */
export class RunWorkflow extends Command.Service<RunWorkflow>()("docs/RunWorkflow", {
  args: Plan.fields,
  success: Heard,
  error: RunBroke,
  stream: true,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Runner,
      ({ run }) =>
        (plan) =>
          run(plan)
    )
  )
}

export const runnerLayer = RunWorkflow.layer.pipe(Layer.provide(layerRunner))
