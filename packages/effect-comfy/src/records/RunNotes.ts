/**
 * The notes that ComfyUI's add-on takes of a run. `RunRecorder` asks for them when a
 * program provides this service, and keeps them in the record as `inside` (`RunInside`).
 *
 * ```ts
 * comfy("Run", { workflow }).pipe(RunRecorder.record({ workflow, comfy }), Stream.provide(RunNotes.layer))
 * ```
 *
 * They come from the ComfyUI that a `ComfyConnection` reaches. A host that others use too
 * does not pass them on, since they can name the prompts of others. A page behind a host asks a
 * route of your server's own, as in
 * [Run records](https://github.com/mannyc2/effect-comfy/blob/main/docs/run-records.md#what-went-on-inside-comfyui).
 *
 * @since 0.0.14
 */
import { Context, Effect, Layer, Option, Schema } from "effect"
import { HttpBody, HttpClientRequest } from "effect/http"
import { ComfyConnection } from "../ComfyConnection.ts"
import { decodeJson, drain } from "../internal/http.ts"
import { ifRunning } from "../internal/ifRunning.ts"
import { Inside } from "./RunInside.ts"

/**
 * Asks what a prompt did inside ComfyUI, while it runs or after. None when nobody noted it:
 * ComfyUI does not have the add-on, or has forgotten the prompt. It never fails, as no
 * run depends on it.
 *
 * @since 0.0.14
 * @category services
 */
export class RunNotes extends Context.Service<
  RunNotes,
  { readonly look: (promptId: string) => Effect.Effect<Option.Option<Inside>> }
>()("effect-comfy/records/RunNotes") {}

const Unknown = Schema.Struct({ state: Schema.Literal("unknown") })
const Answer = Schema.Union([Unknown, Inside])
const isUnknown = Schema.is(Unknown)

/**
 * Asks the add-on of the ComfyUI that the connection is to. That starts no ComfyUI that runs
 * on demand, nor does it keep one from ending.
 *
 * @since 0.0.14
 * @category layers
 */
export const layer: Layer.Layer<RunNotes, never, ComfyConnection> = Layer.effect(
  RunNotes,
  Effect.map(ComfyConnection, ({ http }) =>
    RunNotes.of({
      look: Effect.fnUntraced(
        function* (promptId: string) {
          const body = HttpBody.jsonUnsafe({ prompt: promptId })
          const response = yield* http.execute(HttpClientRequest.post("/api/effect_comfy/runs/look", { body }))
          if (response.status !== 200) {
            yield* drain(response)
            return Option.none()
          }
          const answer = yield* decodeJson(response, Answer)
          return isUnknown(answer) ? Option.none() : Option.some(answer)
        },
        Effect.catchCause((cause) =>
          Effect.as(Effect.logDebug("ComfyUI's add-on told nothing of a run", cause), Option.none())
        ),
        (asked) => ifRunning(asked)
      )
    })
  )
)
