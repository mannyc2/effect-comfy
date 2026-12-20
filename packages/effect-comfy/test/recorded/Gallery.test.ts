/**
 * Every template of ComfyUI's gallery, converted to the API format by the
 * library and by ComfyUI's own editor, compared input by input.
 *
 * The report, `__snapshots__/gallery-<version>.txt`, has a line per template:
 * `same`, where the conversion differs, or why the library refused it. A
 * change to the conversion shows up as a change to that file, template by
 * template, so it is reviewed rather than missed; `vitest -u` writes the new
 * report.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Equal, Layer, Option, Order, Record, Result, Schema, String } from "effect"
import { EditorWorkflow, NodeSpec } from "../../src/workflow/index.ts"
import * as Recording from "./Recording.ts"

/** What the recorder writes for an input the editor's 3D viewer fills (`scripts/fixtures/Record.ts`). */
const viewerValue = "<filled by the editor's 3D viewer when it queues>"

const ApiNode = Schema.Struct({ class_type: Schema.String, inputs: Schema.Record(Schema.String, Schema.Unknown) })
const decodeApiNode = Schema.decodeUnknownOption(ApiNode)

const encodeJson = Schema.encodeOption(Schema.fromJsonString(Schema.Unknown))
const show = (value: unknown) => {
  const text = Option.getOrElse(encodeJson(value), () => "?")
  return text.length > 40 ? `${String.slice(text, 0, 37)}...` : text
}

/** How the library's conversion of one template differs from the editor's. */
const differences = (
  ours: Readonly<Record<string, unknown>>,
  theirs: Readonly<Record<string, unknown>>
): ReadonlyArray<string> =>
  Array.flatMap(
    Array.sort(Array.dedupe([...Record.keys(theirs), ...Record.keys(ours)]), Order.String),
    (id: string) => {
      const mine = Option.flatMap(Record.get(ours, id), (node) => decodeApiNode(node))
      const editor = Option.flatMap(Record.get(theirs, id), (node) => decodeApiNode(node))
      if (Option.isNone(mine)) {
        return [`node ${id} (${Option.match(editor, { onNone: () => "?", onSome: (n) => n.class_type })}) missing`]
      }
      if (Option.isNone(editor)) {
        return [`node ${id} (${mine.value.class_type}) not queued by the editor`]
      }
      const { class_type: classType } = editor.value
      if (mine.value.class_type !== classType) {
        return [`node ${id} is ${mine.value.class_type}, not ${classType}`]
      }
      const inputs = Array.sort(
        Array.dedupe([...Record.keys(editor.value.inputs), ...Record.keys(mine.value.inputs)]),
        Order.String
      )
      return Array.filterMap(inputs, (input) => {
        const a = Record.get(mine.value.inputs, input)
        const b = Record.get(editor.value.inputs, input)
        if (Option.isSome(b) && b.value === viewerValue) {
          return Result.failVoid
        }
        if (Option.isNone(a)) {
          return Result.succeed(`${classType}.${input} missing`)
        }
        if (Option.isNone(b)) {
          return Result.succeed(`${classType}.${input} not sent by the editor`)
        }
        return Equal.equals(a.value, b.value)
          ? Result.failVoid
          : Result.succeed(`${classType}.${input}: ${show(a.value)}, editor ${show(b.value)}`)
      })
    }
  )

const statuses = ["same", "differs", "refused", "editor refuses", "both refuse"] as const

// One line of the report: a template, and how its conversion went.
const line = Effect.fnUntraced(function* (
  template: Recording.Template,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>
): Effect.fn.Return<readonly [status: (typeof statuses)[number], text: string]> {
  const ours = yield* Effect.result(
    Effect.flatMap(EditorWorkflow.decode(template.workflow), (editor) => EditorWorkflow.toApi(editor, specs))
  )
  const theirs = template.editor
  if ("error" in theirs) {
    return Result.isFailure(ours)
      ? ["both refuse", `${template.name}: both refuse (editor: ${theirs.error})`]
      : ["editor refuses", `${template.name}: the editor refuses (${theirs.error})`]
  }
  if (Result.isFailure(ours)) {
    const reasons = Array.dedupe(
      Array.map(ours.failure.problems, (problem) =>
        EditorWorkflow.Problem.match(problem, {
          WidgetsMismatch: ({ classType, expected, actual }) =>
            `WidgetsMismatch ${classType} (${actual} saved for ${expected})`,
          UnknownNodeClass: ({ classType }) => `UnknownNodeClass ${classType}`,
          QueueTimeValue: ({ input }) => `QueueTimeValue ${input}`,
          Unresolved: ({ input }) => `Unresolved ${input}`,
          GroupNodes: () => "GroupNodes",
          Malformed: () => "Malformed",
          // What only `fromApi` reports.
          EditorOnlyClass: ({ classType }) => `EditorOnlyClass ${classType}`,
          MalformedLink: ({ input }) => `MalformedLink ${input}`,
          MissingSource: ({ input }) => `MissingSource ${input}`,
          MissingOutput: ({ input }) => `MissingOutput ${input}`,
          Loop: () => "Loop",
          UnknownInput: ({ classType, input }) => `UnknownInput ${classType}.${input}`,
          Unplaceable: ({ input }) => `Unplaceable ${input}`
        })
      )
    )
    return ["refused", `${template.name}: refused: ${Array.join(Array.sort(reasons, Order.String), ", ")}`]
  }
  const found = differences(ours.success, theirs.output)
  if (!Array.isReadonlyArrayNonEmpty(found)) {
    return ["same", `${template.name}: same`]
  }
  const shown = Array.take(found, 3)
  const more = found.length > shown.length ? ` (and ${found.length - shown.length} more)` : ""
  return ["differs", `${template.name}: differs: ${Array.join(shown, "; ")}${more}`]
})

for (const version of Recording.recorded) {
  layer(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer)))(`ComfyUI ${version} gallery`, (it) => {
    it.effect(
      "converts every template as the editor does, or says why not",
      ({ expect }) =>
        Effect.gen(function* () {
          const recording = yield* Recording.Recording
          const objectInfo = yield* Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(yield* recording.objectInfo)
          const specs = NodeSpec.fromObjectInfo(objectInfo)
          const templates = yield* recording.templates
          const lines = yield* Effect.forEach(templates, (template) => line(template, specs))
          const counts = Array.map(statuses, (status) => `${status}: ${Array.countBy(lines, ([s]) => s === status)}`)
          const report = Array.join(
            [
              `ComfyUI ${version}: ${templates.length} templates`,
              ...counts,
              "",
              ...Array.map(lines, ([, text]) => text),
              ""
            ],
            "\n"
          )
          assert.strictEqual(lines.length, recording.manifest.templates)
          yield* Effect.promise(() => expect(report).toMatchFileSnapshot(`./__snapshots__/gallery-${version}.txt`))
        }),
      { timeout: 120_000 }
    )
  })
}
