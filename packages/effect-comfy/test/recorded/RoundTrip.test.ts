/**
 * Every template of ComfyUI's gallery that `toApi` converts, converted back
 * to the editor's format by `fromApi` and to the API format again.
 *
 * The report, `__snapshots__/round-trip-<version>.txt`, has a line per
 * template: `same` when `toApi(fromApi(api))` is `api` with its nodes
 * renumbered as `fromApi` documents, where it differs, or why `fromApi`
 * refused it. Templates `toApi` refuses are left out, since there is no API
 * workflow to start from; `gallery-<version>.txt` says why. `vitest -u`
 * writes the new report.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Equal, Layer, Option, Order, Predicate, Record, Result, Schema } from "effect"
import type { ApiWorkflow } from "../../src/workflow/index.ts"
import { EditorWorkflow, NodeSpec, WorkflowProblem } from "../../src/workflow/index.ts"
import * as ApiGraph from "../../src/internal/apiGraph.ts"
import { typesMatch } from "../../src/internal/linkTypes.ts"
import * as Recording from "./Recording.ts"

type Workflow = Readonly<Record<string, ApiWorkflow.ApiNode>>

// A whole number written plainly, the ids `fromApi` keeps.
const wholeNumber = /^(?:0|[1-9][0-9]*)$/u

// The API workflow with each node under the id `fromApi` gives it: a whole
// number stays, any other id gets the next number after the largest of
// those, in the workflow's order. Links follow their source.
const renumbered = (workflow: Workflow): Workflow => {
  const ids = Record.keys(workflow)
  const kept = Array.filter(ids, (id) => wholeNumber.test(id))
  const largest = Array.reduce(kept, 0, (last, id) => Math.max(last, Number(id)))
  const others = Array.filter(ids, (id) => !wholeNumber.test(id))
  const renamed = new Map<string, string>([
    ...Array.map(kept, (id) => [id, id] as const),
    ...Array.map(others, (id, index) => [id, `${largest + index + 1}`] as const)
  ])
  const rename = (id: string) => renamed.get(id) ?? id
  return Record.fromEntries(
    Array.map(Record.toEntries(workflow), ([id, node]) => [
      rename(id),
      {
        ...node,
        inputs: Record.map(node.inputs, (value) => (ApiGraph.isLink(value) ? [rename(value[0]), value[1]] : value))
      }
    ])
  )
}

// `_meta` is ComfyUI's key, read in this one place.
const metaOf = ({ _meta: meta }: ApiWorkflow.ApiNode) => meta

const encodeJson = Schema.encodeOption(Schema.fromJsonString(Schema.Unknown))
const show = (value: unknown) => Option.getOrElse(encodeJson(value), () => "?")

const typeText = (type: unknown): string => (Predicate.isString(type) ? type : show(type))

// The links of an editor workflow whose type their socket does not take, which
// the editor would not connect.
const misfits = (editor: EditorWorkflow.EditorWorkflow): ReadonlyArray<string> => {
  const sockets = Array.flatMap(editor.nodes, (node) =>
    Array.map(node.inputs ?? [], ({ link, name, type }) => ({
      link,
      name: `${node.type}.${name}`,
      type: typeText(type)
    }))
  )
  const typeOf = new Map(
    Array.filterMap(editor.links ?? [], (link) =>
      Array.isArray(link) ? Result.succeed([link[0], typeText(link[5])] as const) : Result.failVoid
    )
  )
  return Array.filterMap(sockets, ({ link, name, type }) => {
    const given = Predicate.isNumber(link) ? typeOf.get(link) : undefined
    return given === undefined || typesMatch(given, type)
      ? Result.failVoid
      : Result.succeed(`${name} takes ${type}, not ${given}`)
  })
}

// How the workflow `fromApi` and `toApi` gave back differs from the one they
// were given, input by input.
const differences = (back: Workflow, given: Workflow): ReadonlyArray<string> =>
  Array.flatMap(
    Array.sort(Array.dedupe([...Record.keys(given), ...Record.keys(back)]), Order.String),
    (id: string): ReadonlyArray<string> =>
      Option.match(Option.all([Record.get(back, id), Record.get(given, id)]), {
        onNone: () => [`node ${id} ${Record.has(back, id) ? "added" : "lost"}`],
        onSome: ([mine, theirs]) => [
          ...(mine.class_type === theirs.class_type ? [] : [`node ${id} is ${mine.class_type}`]),
          ...(Equal.equals(metaOf(mine), metaOf(theirs)) ? [] : [`node ${id} _meta: ${show(metaOf(mine))}`]),
          ...Array.filterMap(
            Array.sort(Array.dedupe([...Record.keys(theirs.inputs), ...Record.keys(mine.inputs)]), Order.String),
            (input) => {
              const a = Record.get(mine.inputs, input)
              const b = Record.get(theirs.inputs, input)
              return Equal.equals(a, b)
                ? Result.failVoid
                : Result.succeed(
                    `${theirs.class_type}.${input}: ${Option.match(a, { onNone: () => "missing", onSome: (value) => show(value) })}`
                  )
            }
          )
        ]
      })
  )

const statuses = ["same", "differs", "refused"] as const

// One line of the report, or none for a template `toApi` refuses.
const line = Effect.fnUntraced(function* (
  template: Recording.Template,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>
): Effect.fn.Return<Option.Option<readonly [status: (typeof statuses)[number], text: string]>> {
  const api = yield* Effect.option(
    Effect.flatMap(EditorWorkflow.decode(template.workflow), (editor) => EditorWorkflow.toApi(editor, specs))
  )
  if (Option.isNone(api)) {
    return Option.none()
  }
  const back = yield* Effect.result(
    EditorWorkflow.fromApi(api.value, specs).pipe(
      Effect.tap((editor) => Effect.sync(() => assert.deepStrictEqual(misfits(editor), [], template.name))),
      Effect.flatMap((editor) => EditorWorkflow.decode(editor)),
      Effect.flatMap((editor) => EditorWorkflow.toApi(editor, specs))
    )
  )
  if (Result.isFailure(back)) {
    // Every node is still there when only what is in the way is left out.
    const without = yield* Effect.orDie(EditorWorkflow.fromApi(api.value, specs, { unplaceable: "drop" }))
    assert.strictEqual(without.nodes.length, Record.size(api.value), template.name)
    const reasons = Array.map(back.failure.problems, (problem) => WorkflowProblem.describe(problem))
    return Option.some([
      "refused",
      `${template.name}: refused: ${Array.join(Array.dedupe(Array.sort(reasons, Order.String)), " ")}`
    ])
  }
  const found = differences(back.success, renumbered(api.value))
  if (!Array.isReadonlyArrayNonEmpty(found)) {
    return Option.some(["same", `${template.name}: same`])
  }
  const shown = Array.take(found, 3)
  const more = found.length > shown.length ? ` (and ${found.length - shown.length} more)` : ""
  return Option.some(["differs", `${template.name}: differs: ${Array.join(shown, "; ")}${more}`])
})

for (const version of Recording.recorded) {
  layer(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer)))(
    `ComfyUI ${version} gallery, there and back`,
    (it) => {
      it.effect(
        "gives back every API workflow it is given, or says why not",
        ({ expect }) =>
          Effect.gen(function* () {
            const recording = yield* Recording.Recording
            const objectInfo = yield* Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(yield* recording.objectInfo)
            const specs = NodeSpec.fromObjectInfo(objectInfo)
            const templates = yield* recording.templates
            const lines = Array.getSomes(yield* Effect.forEach(templates, (template) => line(template, specs)))
            const counts = Array.map(statuses, (status) => `${status}: ${Array.countBy(lines, ([s]) => s === status)}`)
            const report = Array.join(
              [
                `ComfyUI ${version}: ${lines.length} of ${templates.length} templates converted by toApi`,
                ...counts,
                "",
                ...Array.map(lines, ([, text]) => text),
                ""
              ],
              "\n"
            )
            assert.isTrue(Array.isReadonlyArrayNonEmpty(lines))
            yield* Effect.promise(() => expect(report).toMatchFileSnapshot(`./__snapshots__/round-trip-${version}.txt`))
          }),
        { timeout: 120_000 }
      )
    }
  )
}
