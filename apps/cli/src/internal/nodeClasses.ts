/**
 * The node classes a workflow uses, for the commands that read a workflow
 * against them without running it.
 */
import { Array, Effect, Option, Record, type Scope } from "effect"
import type { Headers } from "effect/http"
import { RpcClient } from "effect/rpc"
import type { ComfyClient, ComfyError } from "effect-comfy"
import type { NodeSpec } from "effect-comfy/workflow"

/**
 * The classes in `saved`, all of them, or without a saved node list just
 * `classTypes`, asked of the server through `client` one class at a time, in
 * a scope that closes once it has them. A class the server lacks comes back
 * empty, so the caller can say which.
 */
export const nodeClasses = <E, R, EH = never, RH = never>(
  classTypes: ReadonlyArray<string>,
  saved: Option.Option<NodeSpec.ObjectInfo>,
  client: Effect.Effect<ComfyClient.ComfyClient["Service"], E, R>,
  headers?: Effect.Effect<Headers.Headers, EH, RH>
): Effect.Effect<NodeSpec.ObjectInfo, ComfyError.ComfyRequestError | E | EH, Exclude<R, Scope.Scope> | RH> =>
  Option.match(saved, {
    onSome: (all) => Effect.succeed(all),
    onNone: () => {
      const fetchClasses = Effect.scoped(
        Effect.flatMap(client, (comfy) =>
          Effect.map(
            Effect.forEach(classTypes, (nodeClass) => comfy("GetObjectInfo", { nodeClass }), { concurrency: 4 }),
            (found) => Record.fromEntries(Array.flatMap(found, (classes) => Record.toEntries(classes)))
          )
        )
      )
      return headers === undefined
        ? fetchClasses
        : Effect.provideServiceEffect(fetchClasses, RpcClient.CurrentHeaders, headers)
    }
  })
