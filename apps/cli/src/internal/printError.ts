/**
 * How the hand-written commands report a declared error: printed as JSON,
 * as the derived commands do.
 */
import { Console, Effect, Schema } from "effect"
import { Rpc } from "effect/rpc"
import { type ComfyError, ComfyRpcs } from "effect-comfy"
import { RpcCli } from "effect-comfy/cli"
import type { EditorWorkflow, Template } from "effect-comfy/workflow"

/** What `RunTemplate` declares it can fail with. */
export type DeclaredError =
  | ComfyError.ComfyRequestError
  | ComfyError.PromptValidationError
  | ComfyError.PromptNotFound
  | ComfyError.RunFailed
  | ComfyError.RunInterrupted
  | ComfyError.WorkflowNotFound
  | Template.TemplateInvalid
  | EditorWorkflow.ConversionFailed

const Declared = Rpc.exitSchema(ComfyRpcs.RunTemplate).error
const DeclaredJson = Schema.fromJsonString(Schema.toCodecJson(Declared), { space: 2 })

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
  Schema.encodeEffect(DeclaredJson)(error).pipe(
    Effect.flatMap((json) => Console.error(json)),
    Effect.andThen(Effect.fail(new RpcCli.ProcedureFailed({ tag })))
  )
