/** Reading a workflow in the editor's format, and the template settings it carries. */
import { Effect, Option, Record, Schema } from "effect"
import * as Template from "../../Template.ts"
import { WorkflowProblem } from "../../WorkflowProblem.ts"
import { ConversionFailed } from "./conversionFailed.ts"
import { EditorWorkflow } from "./model.ts"

const decodeEditor = Schema.decodeUnknownEffect(EditorWorkflow)

/**
 * Reads a workflow in the editor's format.
 *
 * **Example** (Reading a workflow saved with File > Save)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const editor = Effect.runSync(EditorWorkflow.decode(Samples.txt2imgEditor))
 *
 * editor.nodes.length // => 7
 * editor["last_node_id"] // => 9
 * ```
 *
 * **Example** (Rejecting a workflow in the API format)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const failure = Effect.runSync(Effect.flip(EditorWorkflow.decode(Samples.txt2img)))
 *
 * failure.problems[0]._tag // => "Malformed"
 * ```
 *
 * @since 0.0.0
 * @category decoding
 */
export const decode = (workflow: unknown): Effect.Effect<EditorWorkflow, ConversionFailed> =>
  Effect.mapError(
    decodeEditor(workflow),
    (error) =>
      new ConversionFailed({
        problems: [WorkflowProblem.cases.Malformed.make({ message: error.message })]
      })
  )

const decodeSettings = Schema.decodeUnknownEffect(Template.Settings)

/**
 * The template settings a saved workflow carries under
 * `extra["effect-comfy"]`, which the editor keeps and ignores.
 *
 * **Example** (Reading the parameter names a workflow declares)
 *
 * ```ts import.meta.vitest
 * import { Effect, Option } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const saved = { ...Samples.txt2imgEditor, extra: { "effect-comfy": { params: { prompt: { input: "Positive.text" } } } } }
 * const editor = Effect.runSync(EditorWorkflow.decode(saved))
 *
 * Effect.runSync(EditorWorkflow.settings(editor)) // => Option.some({ params: { prompt: { input: "Positive.text" } } })
 * ```
 *
 * @since 0.0.0
 * @category decoding
 */
export const settings = (
  editor: EditorWorkflow
): Effect.Effect<Option.Option<Template.Settings>, Template.TemplateInvalid> =>
  Option.match(Record.get(editor.extra ?? {}, Template.settingsKey), {
    onNone: () => Effect.succeedNone,
    onSome: (raw) =>
      decodeSettings(raw).pipe(
        Effect.asSome,
        Effect.mapError(
          (error) =>
            new Template.TemplateInvalid({
              problems: [WorkflowProblem.cases.BadSettings.make({ message: error.message })]
            })
        )
      )
  })
