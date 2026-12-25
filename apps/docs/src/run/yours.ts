/** Runs workflows on a ComfyUI that someone connected. */
import { Array, Context, Effect, Exit, Layer, MutableHashMap, Option, Stream } from "effect"
import { SecureRandom } from "effect/crypto"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { comfyAt, Comfys } from "../comfy/Comfys.ts"
import { follow, Pictures } from "./follow.ts"
import { type Plan, RunBroke } from "./Heard.ts"

/**
 * Takes a prompt back that the page found in ComfyUI. The library does so only
 * with one that the same call has queued.
 */
const cancel = Effect.fnUntraced(
  function* (comfy: ComfyClient.ComfyClient["Service"], promptId: ComfySchema.PromptId) {
    yield* comfy("CancelQueued", { promptIds: [promptId] })
    const { running } = yield* comfy("GetQueue")
    // An old ComfyUI stops whatever runs, whichever prompt it is asked to stop.
    if (Array.some(running, (each) => each.promptId === promptId)) {
      yield* comfy("Interrupt", { promptId })
    }
  },
  Effect.timeout("5 seconds"),
  (stopping) => Effect.ignore(stopping)
)

/** Gives what runs a plan at an address. */
export const start = Effect.gen(function* () {
  const comfys = yield* Comfys
  const pictures = yield* Layer.build(Pictures.layer)
  /**
   * The prompts that ComfyUI may still have, though the page has lost them. A
   * run of the same workflow follows that one, so that nothing runs twice.
   */
  const lost = MutableHashMap.empty<Pick<Plan, "workflow"> & { readonly at: string }, ComfySchema.PromptId>()
  return ({ workflow }: Plan, at: string) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const context = yield* Effect.mapError(
          comfyAt(comfys, at),
          ({ _tag, message }) => new RunBroke({ type: _tag, message })
        )
        const comfy = Context.get(context, ComfyClient.ComfyClient)
        const key = { at, workflow }
        const found = MutableHashMap.get(lost, key)
        const promptId = Option.getOrElse(found, () => ComfySchema.PromptId.make(SecureRandom.uuidV4Unsafe()))
        MutableHashMap.remove(lost, key)
        // Nobody timed one that went on without the page.
        return follow(comfy, workflow, { by: "model", isTimed: Option.isNone(found), promptId }).pipe(
          Stream.tapError(({ isLost }) =>
            Effect.sync(() => {
              if (isLost === true) {
                MutableHashMap.set(lost, key, promptId)
              }
            })
          ),
          Stream.onExit((exit) =>
            Option.isSome(found) && Exit.hasInterrupts(exit) ? cancel(comfy, promptId) : Effect.void
          )
        )
      })
    ).pipe(Stream.provideContext(pictures))
})
