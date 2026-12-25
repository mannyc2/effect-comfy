/**
 * Calls that only make sense while ComfyUI runs: a look at how a prompt is
 * doing, the end of a session, the types an open editor shows. A connection that
 * starts ComfyUI for a call (`effect-comfy/local`) does not for these, nor do
 * they keep that ComfyUI or its models from going when nobody else uses it.
 *
 * What calls ComfyUI from here marks its own with `ifRunning`. A caller marks its
 * calls with the header, which `HonorIfRunning` reads where they are answered.
 */
import { Context, Effect, Layer, Option } from "effect"
import { Headers } from "effect/http"
import { RpcMiddleware } from "effect/rpc"

/** The header of a call that `ComfyClient.ifRunning` marks. */
export const header = "x-comfy-if-running"

/** Whether the requests of this fiber are only for a ComfyUI that runs. */
export const IfRunning = Context.Reference<boolean>("effect-comfy/internal/IfRunning", {
  defaultValue: () => false
})

/** Has the requests of `self` start no ComfyUI, and not count as using it. */
export const ifRunning = <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.provideService(self, IfRunning, true)

/** Has a group's handlers go by the header of each call. */
export class HonorIfRunning extends RpcMiddleware.Service<HonorIfRunning>()("effect-comfy/internal/HonorIfRunning") {}

export const layer: Layer.Layer<HonorIfRunning> = Layer.succeed(HonorIfRunning, (effect, { headers }) =>
  Option.isSome(Headers.get(headers, header)) ? ifRunning(effect) : effect
)
