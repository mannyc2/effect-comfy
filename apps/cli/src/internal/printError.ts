/**
 * How the hand-written commands report a declared error: printed as JSON,
 * as the derived commands do.
 */
import { type Effect, Schema } from "effect"
import { Rpc } from "effect/rpc"
import { type ComfyError, ComfyRpcs } from "effect-comfy"
import { RpcCli } from "effect-comfy/cli"
import type { EditorWorkflow, Template } from "effect-comfy/workflow"

/** What the procedures behind the hand-written commands declare they can fail with. */
export type DeclaredError =
  | ComfyError.ComfyRequestError
  | ComfyError.PromptValidationError
  | ComfyError.PromptNotFound
  | ComfyError.RunFailed
  | ComfyError.RunInterrupted
  | ComfyError.WorkflowNotFound
  | Template.TemplateInvalid
  | EditorWorkflow.ConversionFailed
  | ComfyError.AssetNotFound
  | ComfyError.AssetFileMissing
  | ComfyError.AssetBlobNotFound
  | ComfyError.AssetsDisabled
  | ComfyError.AssetRefused

const Declared = Schema.Union([
  Rpc.exitSchema(ComfyRpcs.RunTemplate).error,
  Rpc.exitSchema(ComfyRpcs.GetAssetContentStream).error,
  Rpc.exitSchema(ComfyRpcs.CreateAssetFromHash).error
])

/** Whether an error is one `printDeclared` prints. */
export const isDeclared: (error: unknown) => error is DeclaredError = Schema.is(Declared)

/**
 * Prints a declared error as JSON and fails with `ProcedureFailed`, for
 * `Effect.catchIf` with `isDeclared`; anything else is left for `runMain` to
 * report.
 */
export const printDeclared = (
  error: DeclaredError,
  tag: string
): Effect.Effect<never, RpcCli.ProcedureFailed | Schema.SchemaError> =>
  RpcCli.printFailure({ tag, schema: Declared, error })
