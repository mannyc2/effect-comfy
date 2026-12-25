/**
 * The calls of the page of `comfy app`. They go over one WebSocket, `/rpc`,
 * which opens only for a page that logged in, so none of them checks that again.
 *
 * The page gets these and not `ComfyRpcs`: a run belongs to the server, which
 * goes on with it when the page is closed or read again.
 */
import { Schema } from "effect"
import { ComfyError, ComfySchema } from "effect-comfy"
import { RunRecord } from "effect-comfy/records"
import { Rpc, RpcGroup } from "effect/rpc"
import {
  App,
  Comparison,
  Document,
  DocumentId,
  DocumentName,
  Opening,
  Revision,
  RunDetail,
  RunSummary,
  Values
} from "./AppSchema.ts"

/** No workflow with this id is open. */
export class DocumentNotFound extends Schema.TaggedError<DocumentNotFound, { readonly brand: unique symbol }>()(
  "DocumentNotFound",
  { id: DocumentId }
) {}

/** The file changed since the form was made. The next `Document` has the new form. */
export class DocumentChanged extends Schema.TaggedError<DocumentChanged, { readonly brand: unique symbol }>()(
  "DocumentChanged",
  { revision: Schema.optional(Revision) }
) {}

/** What was opened is no workflow, for `reason`. */
export class NotAWorkflow extends Schema.TaggedError<NotAWorkflow, { readonly brand: unique symbol }>()("NotAWorkflow", {
  reason: Schema.String
}) {}

/** There is no run with this id, or its files were removed to save space. */
export class NoSuchRun extends Schema.TaggedError<NoSuchRun, { readonly brand: unique symbol }>()("NoSuchRun", {
  id: RunRecord.RunId
}) {}

/** The folder of the runs cannot be read or written, for `reason`. */
export class StoreFailed extends Schema.TaggedError<StoreFailed, { readonly brand: unique symbol }>()("StoreFailed", {
  reason: Schema.String
}) {}

export const GetApp = Rpc.make("GetApp", { success: App })

/** The workflows saved in ComfyUI. It starts no ComfyUI. */
export const ListSaved = Rpc.make("ListSaved", {
  success: Schema.Array(ComfySchema.WorkflowEntry),
  error: ComfyError.ComfyRequestError
})

export const OpenDocument = Rpc.make("OpenDocument", {
  payload: { opening: Opening },
  success: DocumentName,
  error: Schema.Union([NotAWorkflow, StoreFailed, ComfyError.ComfyRequestError])
})

/** A workflow now and after every change of its file or its form. */
export const WatchDocument = Rpc.make("WatchDocument", {
  payload: { id: DocumentId },
  success: Document,
  error: DocumentNotFound,
  stream: true
})

/** Asks ComfyUI about the workflow again, and starts ComfyUI for it when it runs on demand. */
export const CheckDocument = Rpc.make("CheckDocument", { payload: { id: DocumentId }, error: DocumentNotFound })

/**
 * Runs a workflow with `values` for the inputs that were changed, and answers
 * once the run is kept, before ComfyUI has seen it. The same `promptId` again
 * gives the first run, so a call that is sent twice runs once.
 *
 * `base` is the run that the changes are told against.
 */
export const StartRun = Rpc.make("StartRun", {
  payload: {
    promptId: ComfySchema.NewPromptId,
    document: DocumentId,
    revision: Revision,
    values: Values,
    base: Schema.optional(RunRecord.RunId)
  },
  success: RunRecord.RunId,
  error: Schema.Union([DocumentNotFound, DocumentChanged, StoreFailed])
})

/** Takes a run off ComfyUI's queue, or interrupts it. */
export const StopRun = Rpc.make("StopRun", {
  payload: { id: RunRecord.RunId },
  error: Schema.Union([NoSuchRun, ComfyError.ComfyRequestError])
})

/** Looks for the prompt of an `Unanswered` run in ComfyUI. It never queues it again. */
export const LookAgain = Rpc.make("LookAgain", { payload: { id: RunRecord.RunId }, error: NoSuchRun })

/** The newest runs, of one workflow or of all, now and after every change. */
export const WatchRuns = Rpc.make("WatchRuns", {
  payload: { document: Schema.optional(DocumentId), limit: Schema.Int },
  success: Schema.Array(RunSummary),
  error: StoreFailed,
  stream: true
})

/** One run now and as it goes on. Stays open after its end. */
export const WatchRun = Rpc.make("WatchRun", {
  payload: { id: RunRecord.RunId },
  success: RunDetail,
  error: NoSuchRun,
  stream: true
})

export const CompareRuns = Rpc.make("CompareRuns", {
  payload: { before: RunRecord.RunId, after: RunRecord.RunId },
  success: Comparison,
  error: NoSuchRun
})

export class AppRpcs extends RpcGroup.make(
  GetApp,
  ListSaved,
  OpenDocument,
  WatchDocument,
  CheckDocument,
  StartRun,
  StopRun,
  LookAgain,
  WatchRuns,
  WatchRun,
  CompareRuns
) {}
