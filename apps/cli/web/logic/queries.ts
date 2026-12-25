/** What the page shows, as the server sends it. */
import { Effect, Schema } from "effect"
import { Query } from "effect/ui"
import { ComfyError, ComfySchema } from "effect-comfy"
import { RunRecord } from "effect-comfy/records"
import { RpcClientError } from "effect/rpc"
import { DocumentNotFound, NoSuchRun, StoreFailed } from "../../src/app/contract/AppRpcs.ts"
import { App, Comparison, Document, DocumentId, RunDetail, RunSummary } from "../../src/app/contract/AppSchema.ts"
import { AppClient } from "./AppClient.ts"

const { RpcClientError: Unreachable } = RpcClientError

export class AppInfo extends Query.Service<AppInfo>()("comfy/app/AppInfo", {
  success: App,
  error: Unreachable,
  staleTime: "1 minute"
}) {
  static readonly layer = this.toLayer(Effect.map(AppClient, (client) => () => client.GetApp()))
}

export class Saved extends Query.Service<Saved>()("comfy/app/Saved", {
  success: Schema.Array(ComfySchema.WorkflowEntry),
  error: Schema.Union([ComfyError.ComfyRequestError, Unreachable]),
  staleTime: "10 seconds"
}) {
  static readonly layer = this.toLayer(Effect.map(AppClient, (client) => () => client.ListSaved()))
}

export class LiveDocument extends Query.StreamService<LiveDocument>()("comfy/app/LiveDocument", {
  args: { id: DocumentId },
  success: Document,
  error: Schema.Union([DocumentNotFound, Unreachable])
}) {
  static readonly layer = this.toLayer(Effect.map(AppClient, (client) => ({ id }) => client.WatchDocument({ id })))
}

export class Runs extends Query.StreamService<Runs>()("comfy/app/Runs", {
  args: { document: Schema.optional(DocumentId), limit: Schema.Int },
  success: Schema.Array(RunSummary),
  error: Schema.Union([StoreFailed, Unreachable])
}) {
  static readonly layer = this.toLayer(Effect.map(AppClient, (client) => (args) => client.WatchRuns(args)))
}

export class RunView extends Query.StreamService<RunView>()("comfy/app/RunView", {
  args: { id: RunRecord.RunId },
  success: RunDetail,
  error: Schema.Union([NoSuchRun, Unreachable])
}) {
  static readonly layer = this.toLayer(Effect.map(AppClient, (client) => ({ id }) => client.WatchRun({ id })))
}

export class Compared extends Query.Service<Compared>()("comfy/app/Compared", {
  args: { before: RunRecord.RunId, after: RunRecord.RunId },
  success: Comparison,
  error: Schema.Union([NoSuchRun, Unreachable]),
  staleTime: "5 seconds"
}) {
  static readonly layer = this.toLayer(Effect.map(AppClient, (client) => (args) => client.CompareRuns(args)))
}
