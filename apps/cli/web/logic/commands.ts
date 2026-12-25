/** What the page asks the server to do, and what only a command may do in it. */
import { Effect, Schema } from "effect"
import { SecureRandom } from "effect/crypto"
import { Command } from "effect/ui"
import { ComfyError, ComfySchema } from "effect-comfy"
import { RunRecord } from "effect-comfy/records"
import { RpcClientError } from "effect/rpc"
import { DocumentChanged, DocumentNotFound, NoSuchRun, NotAWorkflow, StoreFailed } from "../../src/app/contract/AppRpcs.ts"
import { DocumentId, DocumentName, Opening, Revision, Values } from "../../src/app/contract/AppSchema.ts"
import { AppClient } from "./AppClient.ts"

const { RpcClientError: Unreachable } = RpcClientError

export class OpenDocument extends Command.Service<OpenDocument>()("comfy/app/OpenDocument", {
  args: { opening: Opening },
  success: DocumentName,
  error: Schema.Union([NotAWorkflow, StoreFailed, ComfyError.ComfyRequestError, Unreachable])
}) {
  static readonly layer = this.toLayer(Effect.map(AppClient, (client) => (args) => client.OpenDocument(args)))
}

export class CheckDocument extends Command.Service<CheckDocument>()("comfy/app/CheckDocument", {
  args: { id: DocumentId },
  success: Schema.Void,
  error: Schema.Union([DocumentNotFound, Unreachable])
}) {
  static readonly layer = this.toLayer(Effect.map(AppClient, (client) => (args) => client.CheckDocument(args)))
}

export class StartRun extends Command.Service<StartRun>()("comfy/app/StartRun", {
  args: {
    promptId: ComfySchema.NewPromptId,
    document: DocumentId,
    revision: Revision,
    values: Values,
    base: Schema.optional(RunRecord.RunId)
  },
  success: RunRecord.RunId,
  error: Schema.Union([DocumentNotFound, DocumentChanged, StoreFailed, Unreachable])
}) {
  static readonly layer = this.toLayer(Effect.map(AppClient, (client) => (args) => client.StartRun(args)))
}

export class StopRun extends Command.Service<StopRun>()("comfy/app/StopRun", {
  args: { id: RunRecord.RunId },
  success: Schema.Void,
  error: Schema.Union([NoSuchRun, ComfyError.ComfyRequestError, Unreachable])
}) {
  static readonly layer = this.toLayer(Effect.map(AppClient, (client) => (args) => client.StopRun(args)))
}

export class LookAgain extends Command.Service<LookAgain>()("comfy/app/LookAgain", {
  args: { id: RunRecord.RunId },
  success: Schema.Void,
  error: Schema.Union([NoSuchRun, Unreachable])
}) {
  static readonly layer = this.toLayer(Effect.map(AppClient, (client) => (args) => client.LookAgain(args)))
}

/** What a run needs that `update` may not make: an id for its prompt, and as many new seeds as it asks for. */
export const Drawn = Schema.Struct({ promptId: ComfySchema.PromptId, seeds: Schema.Array(Schema.Int) })

/** Draws a prompt id and `count` seeds, each from 0 to 2^53 - 1, or to `max` when that is less. */
export class Draw extends Command.Service<Draw>()("comfy/app/Draw", {
  args: { count: Schema.Int, max: Schema.Finite },
  success: Drawn
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const random = yield* SecureRandom.SecureRandom
      return Effect.fnUntraced(function* ({ count, max }: { readonly count: number; readonly max: number }) {
        const top = Math.min(max, Number.MAX_SAFE_INTEGER)
        const seeds = yield* Effect.replicateEffect(random.intBetween(0, top), count)
        return Drawn.make({ promptId: yield* ComfySchema.randomPromptId, seeds })
      })
    })
  )
}
