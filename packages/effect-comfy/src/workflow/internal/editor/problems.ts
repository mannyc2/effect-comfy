/** Why a workflow cannot be converted, and reading one and its settings from a file. */
import { Array, Effect, Option, Record, Schema } from "effect"
import * as Format from "../format.ts"
import * as Template from "../../Template.ts"
import { EditorWorkflow } from "./model.ts"

/**
 * One reason a workflow cannot be converted. `nodeId` is the id the node has in
 * the API format (`"12:5"` inside a subgraph).
 *
 * From the editor's format (`toApi`):
 *
 * - `Malformed`: the file is not a readable editor-format workflow, or a
 *   subgraph in it contains itself.
 * - `GroupNodes`: the workflow uses legacy group nodes. Opening and saving
 *   it in the editor turns them into subgraphs.
 * - `UnknownNodeClass`: the server has no such class, or its definition fails
 *   there, and it is not an editor-only node with a handler.
 * - `WidgetsMismatch`: the node saved `actual` widget values where its class
 *   has `expected`, so they cannot be matched to inputs (the class changed
 *   since the workflow was saved, or a custom node adds widgets). As in the
 *   editor, a save with fewer values is fine when the widgets it lacks have
 *   defaults, and values past the widgets of one of ComfyUI's classes are
 *   skipped. Past those of a custom node's class, only `null`s are, as its
 *   script's display widgets save them.
 * - `QueueTimeValue`: the editor would rewrite this value when it queues
 *   the workflow, so sending it as saved would run something else.
 * - `Unresolved`: a linked input could not be followed to its source.
 *
 * From the API format (`fromApi`, since 0.0.4), besides `UnknownNodeClass`
 * and `QueueTimeValue`:
 *
 * - `EditorOnlyClass`: the class has the name of one of `VirtualNodes`', an
 *   editor-only class that replaces the server's in the editor and is never
 *   queued.
 * - `MalformedLink`: an input holds a list that is not a link, the id of a
 *   node and the number of one of its outputs. ComfyUI reads every list as
 *   a link.
 * - `MissingSource`: an input is linked to a node the workflow does not have.
 * - `MissingOutput`: an input is linked to an output that its source node's
 *   class (`sourceClass`) does not have; `outputs` is how many it has.
 * - `Loop`: `nodes` feed each other in a loop, which ComfyUI cannot run.
 * - `UnknownInput`: the node sets an input that it does not have in the
 *   editor: one its class does not declare, or that the option its
 *   DynamicCombo holds or the rows of its DynamicGroup do not add.
 * - `Unplaceable`: the editor cannot hold the input as the workflow gives
 *   it, for `reason`: a value for an input that is only a socket, a link to
 *   a widget that has no socket, or a value other than the one the editor
 *   sends for a widget of its own.
 *
 * @since 0.0.0
 * @category errors
 */
export const Problem = Schema.TaggedUnion({
  Malformed: { message: Schema.String },
  GroupNodes: {},
  UnknownNodeClass: { nodeId: Schema.String, classType: Schema.String },
  WidgetsMismatch: { nodeId: Schema.String, classType: Schema.String, expected: Schema.Int, actual: Schema.Int },
  QueueTimeValue: { nodeId: Schema.String, input: Schema.String, reason: Schema.String },
  Unresolved: { nodeId: Schema.String, input: Schema.String, reason: Schema.String },
  EditorOnlyClass: { nodeId: Schema.String, classType: Schema.String },
  MalformedLink: { nodeId: Schema.String, input: Schema.String },
  MissingSource: { nodeId: Schema.String, input: Schema.String, source: Schema.String },
  MissingOutput: {
    nodeId: Schema.String,
    input: Schema.String,
    source: Schema.String,
    sourceClass: Schema.String,
    slot: Schema.Int,
    outputs: Schema.Int
  },
  Loop: { nodes: Schema.NonEmptyArray(Schema.String) },
  UnknownInput: { nodeId: Schema.String, classType: Schema.String, input: Schema.String },
  Unplaceable: { nodeId: Schema.String, input: Schema.String, reason: Schema.String }
})

/**
 * @since 0.0.0
 * @category errors
 */
export type Problem = typeof Problem.Type

/**
 * What is wrong, and what to do about it.
 *
 * **Example** (Explaining a node saved with too few widget values)
 *
 * ```ts import.meta.vitest
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const problem = EditorWorkflow.Problem.cases.WidgetsMismatch.make({
 *   nodeId: "5",
 *   classType: "EmptyLatentImage",
 *   expected: 3,
 *   actual: 2
 * })
 *
 * EditorWorkflow.describeProblem(problem) // => "Node 5 (EmptyLatentImage) saved 2 widget values where its class has 3. Open it in ComfyUI and save it again."
 * ```
 *
 * @since 0.0.0
 * @category errors
 */
export const describeProblem: (problem: Problem) => string = Problem.match({
  Malformed: ({ message }) =>
    `This is not a workflow in ComfyUI's editor format: ${message}. Save it from ComfyUI again (File > Save).`,
  GroupNodes: () =>
    "This workflow uses legacy group nodes. Open it in ComfyUI and save it again to turn them into subgraphs.",
  UnknownNodeClass: ({ classType, nodeId }) => Format.unknownNodeClass(nodeId, classType),
  WidgetsMismatch: ({ actual, classType, expected, nodeId }) =>
    `Node ${nodeId} (${classType}) saved ${actual} widget values where its class has ${expected}. Open it in ComfyUI and save it again.`,
  QueueTimeValue: ({ input, nodeId, reason }) => `Node ${nodeId}'s ${input}: ${reason}.`,
  Unresolved: ({ input, nodeId, reason }) =>
    `Node ${nodeId}'s ${input}: ${reason}. Reconnect it in ComfyUI and save the workflow again.`,
  EditorOnlyClass: ({ classType, nodeId }) =>
    `Node ${nodeId} is a ${classType}, the name of an editor-only class that replaces the server's in the editor and is never queued, so the editor cannot hold it.`,
  MalformedLink: ({ input, nodeId }) => Format.malformedLink(nodeId, input),
  MissingSource: ({ input, nodeId, source }) => Format.missingSource(nodeId, input, source),
  MissingOutput: (link) => Format.missingOutput(link),
  Loop: ({ nodes }) => Format.loop(nodes),
  UnknownInput: ({ classType, input, nodeId }) =>
    `Node ${nodeId} sets "${input}", which ${classType} does not have in the editor, so the editor would not send it. Remove it, or update the node to the version that has it.`,
  Unplaceable: ({ input, nodeId, reason }) => `Node ${nodeId}'s ${input}: ${reason}.`
})

/**
 * A workflow cannot be converted from the editor's format to the API format,
 * or back. `problems` lists every reason, so they can all be fixed in one
 * pass.
 *
 * @since 0.0.0
 * @category errors
 */
export class ConversionFailed extends Schema.TaggedError<ConversionFailed, { readonly brand: unique symbol }>()(
  "ConversionFailed",
  { problems: Schema.NonEmptyArray(Problem) }
) {
  /**
   * @since 0.0.0
   */
  override get message(): string {
    return Array.join(
      Array.map(this.problems, (problem) => describeProblem(problem)),
      "\n"
    )
  }
}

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
        problems: [Problem.cases.Malformed.make({ message: error.message })]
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
              problems: [Template.Problem.cases.BadSettings.make({ message: error.message })]
            })
        )
      )
  })
