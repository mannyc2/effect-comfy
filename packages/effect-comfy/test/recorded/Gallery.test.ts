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
import { Array, Effect, Equal, Layer, Option, Order, Predicate, Record, Result, Schema, String } from "effect"
import { type ApiWorkflow, EditorWorkflow, NodeSpec } from "../../src/workflow/index.ts"
import * as EditorInputs from "../../src/workflow/internal/editorInputs.ts"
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

// A value other than this one, of the same kind.
const another = (value: unknown): unknown =>
  Predicate.isString(value)
    ? `${value} {and more}`
    : Predicate.isNumber(value)
      ? value + 1
      : Predicate.isBoolean(value)
        ? !value
        : value

// A prompt with another value for each input that its class has a widget for.
const withOthers = (
  prompt: Readonly<Record<string, ApiWorkflow.ApiNode>>,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>
) =>
  Record.map(prompt, (node) => {
    const slots = Option.match(Record.get(specs, node.class_type), { onNone: () => [], onSome: ({ inputs }) => inputs })
    // Another option has other inputs, the editor fills patterns into a prefix,
    // and it works another input out from some.
    const isSettable = (name: string) =>
      name !== "filename_prefix" &&
      Option.isNone(EditorInputs.workedOutFrom(node.class_type, name)) &&
      Array.some(
        slots,
        (slot) =>
          slot.name === name && NodeSpec.takesValue(slot.spec) && !NodeSpec.InputSpec.guards.DynamicCombo(slot.spec)
      )
    return { ...node, inputs: Record.map(node.inputs, (value, name) => (isSettable(name) ? another(value) : value)) }
  })

const inputOf = (
  prompt: Readonly<Record<string, ApiWorkflow.ApiNode>>,
  { input, nodeId }: { readonly nodeId: string; readonly input: string }
) => Option.flatMap(Record.get(prompt, nodeId), ({ inputs }) => Record.get(inputs, input))

const graphsOf = ({ definitions, nodes }: EditorWorkflow.EditorWorkflow) => [
  nodes,
  ...Array.map(definitions?.subgraphs ?? [], (subgraph) => subgraph.nodes)
]

// All that a file has but for the values of its widgets.
const bare = (nodes: ReadonlyArray<EditorWorkflow.Node>) =>
  Array.map(nodes, ({ properties: _, widgets_values: __, widgets_values_named: ___, ...node }) => node)

const withoutValues = (editor: EditorWorkflow.EditorWorkflow) => {
  const { definitions, ...file } = editor
  return {
    ...file,
    nodes: bare(editor.nodes),
    subgraphs: Array.map(definitions?.subgraphs ?? [], (subgraph) => ({ ...subgraph, nodes: bare(subgraph.nodes) }))
  }
}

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

    it.effect(
      "writes other values back into every template, and changes nothing else",
      () =>
        Effect.gen(function* () {
          const recording = yield* Recording.Recording
          const specs = NodeSpec.fromObjectInfo(
            yield* Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(yield* recording.objectInfo)
          )
          const refused = yield* Effect.forEach(yield* recording.templates, ({ name, workflow }) =>
            Effect.gen(function* () {
              const editor = yield* EditorWorkflow.decode(workflow)
              const api = yield* EditorWorkflow.toApi(editor, specs)
              const prompt = withOthers(api, specs)
              const written = yield* Effect.result(EditorWorkflow.withValues(editor, prompt, specs))
              if (Result.isFailure(written)) {
                // One saved value can feed two inputs, of which `withOthers` changed
                // one. Then the refusal is about the other, and all it changed is held.
                const isKept = (problem: EditorWorkflow.Problem) =>
                  EditorWorkflow.Problem.guards.Unplaceable(problem) &&
                  Equal.equals(inputOf(api, problem), inputOf(prompt, problem))
                const problems = Array.filter(written.failure.problems, (problem) => !isKept(problem))
                return Array.isReadonlyArrayNonEmpty(problems)
                  ? [`${name}: ${new EditorWorkflow.ConversionFailed({ problems }).message}`]
                  : []
              }
              assert.deepStrictEqual(yield* EditorWorkflow.toApi(written.success, specs), prompt)
              const ids = Array.map([editor, written.success], (each) =>
                Array.map(graphsOf(each), (nodes) => Array.map(nodes, ({ id }) => id))
              )
              // The editor gives some nodes of a few templates other ids.
              if (Equal.equals(ids[0], ids[1])) {
                assert.deepStrictEqual(withoutValues(written.success), withoutValues(editor))
              }
              return []
              // One that does not convert is in the report above.
            }).pipe(Effect.catchTag("ConversionFailed", () => Effect.succeed([])))
          )
          assert.deepStrictEqual(Array.flatten(refused), [])
        }),
      { timeout: 120_000 }
    )
  })
}
