/**
 * Every template of ComfyUI's gallery, and what is inside each of its
 * subgraphs, drawn in both looks, and some of them in each layout too.
 *
 * Checks what holds for any workflow: that nothing in it is left out, that all
 * of it is inside the picture, and that no text is of a value nobody meant to
 * show. How a node looks is not checked here but in `test/draw`.
 *
 * The report, `__snapshots__/gallery-drawing-<version>.txt`, counts what there
 * was to draw, and names what a new ComfyUI may have more of than the drawing
 * knows: the widgets that only Nodes 2.0 has an editor for, and the classes
 * whose widgets are a guess. After recording one, compare its report with the
 * one before; `vitest -u` writes a new one.
 */
import { NodeServices } from "@effect/platform-node"
import * as Scene from "@effect-diagram/scene/Scene"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, HashSet, Layer, Order, Predicate, Record, Schema, String } from "effect"
import { Fonts, Frame, Layout, Look, WorkflowImage, WorkflowView } from "../../src/draw/index.ts"
import * as Names from "../../src/draw/internal/names.ts"
import { EditorWorkflow, NodeSpec } from "../../src/workflow/index.ts"
import * as Recording from "./Recording.ts"

const looks = { classic: Look.classic, nodes2: Look.nodes2 }
const layouts = { tidy: Layout.tidy, steps: Layout.steps, rows: Layout.rows, cards: Layout.cards }

// Finding places takes longer than all else, so only one in so many is laid out anew.
const every = 60

/** Something to draw, with the text of the file that it is from. */
interface Drawable {
  readonly name: string
  readonly file: string
  readonly view: WorkflowView.WorkflowView
}

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

// A template as the editor opens it, and each of its subgraphs opened.
const drawablesOf = Effect.fnUntraced(function* (
  { name, workflow }: Recording.Template,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>
) {
  const file = yield* encodeJson(workflow)
  const editor = yield* EditorWorkflow.decode(workflow)
  const instances = Names.instancesOf(yield* EditorWorkflow.normalize(editor, specs))
  const insides = yield* Effect.forEach(instances, ({ id }) =>
    Effect.map(WorkflowView.makeInside(editor, specs, id), (view): Drawable => ({
      name: `${name} (${id})`,
      file,
      view
    }))
  )
  return Array.prepend(insides, { name, file, view: yield* WorkflowView.make(editor, specs) })
})

// What the text of a value that nobody meant to show has in it.
const strays = ["undefined", "NaN", "[object "]

// What is wrong with a drawing of a view.
const problemsOf = ({ file, view }: Drawable, scene: Scene.Scene): ReadonlyArray<string> => {
  const parts = HashSet.fromIterable(Array.map(scene.marks, ({ part }) => part))
  const missing = (part: string) => (HashSet.has(parts, part) ? [] : [`${part} is not drawn`])
  // A note can have such a word itself.
  const unmeant = Array.filter(strays, (text) => !String.includes(file, text))
  const texts = Array.flatMap(scene.marks, (mark) => (Predicate.isTagged(mark, "Text") ? mark.lines : []))
  // The rest of what is cut to a box may be anywhere.
  const cut = HashSet.fromIterable(
    Array.flatMap(scene.groups ?? [], ({ clip, id }) => (clip === undefined ? [] : [id]))
  )
  const whole = Array.filter(scene.marks, ({ group }) => group === undefined || !HashSet.has(cut, group))
  return [
    ...Array.flatMap(view.nodes, ({ id }) => missing(`node-${id}`)),
    ...Array.flatMap(view.links, ({ hidden, id }) => (hidden ? [] : missing(`link-${id}`))),
    ...Array.flatMap(view.groups, ({ index }) => missing(`group-${index}`)),
    ...Array.flatMap(texts, (text) =>
      Array.some(unmeant, (stray) => String.includes(text, stray)) ? [`"${text}" is drawn`] : []
    ),
    ...Array.map(Scene.lint(scene, { checks: ["groups", "ids", "names"] }), ({ message }) => message),
    ...Array.map(Scene.lint({ ...scene, marks: whole }, { checks: ["bounds"] }), ({ message }) => message)
  ]
}

// The widgets of a node, with those of a group of rows.
const widgetsOf = ({ widgets }: WorkflowView.Node): ReadonlyArray<WorkflowView.Widget> =>
  Array.flatMap(widgets, (widget) =>
    WorkflowView.WidgetKind.$is("Rows")(widget.kind) ? [widget, ...widget.kind.widgets] : [widget]
  )

const section = (title: string, lines: ReadonlyArray<string>) => [
  "",
  `${title}:`,
  ...(Array.isReadonlyArrayNonEmpty(lines) ? Array.sort(Array.dedupe(lines), Order.String) : ["none"])
]

// The widgets that only Nodes 2.0 has an editor for: what ComfyUI calls each, and where it is.
const editorsOf = (node: WorkflowView.Node): ReadonlyArray<string> =>
  Array.flatMap(widgetsOf(node), ({ kind, name }) =>
    WorkflowView.WidgetKind.$is("Special")(kind) ? [`${kind.type} (${node.classType}.${name})`] : []
  )

const reportOf = (version: string, templates: number, drawables: ReadonlyArray<Drawable>): string => {
  const views = Array.map(drawables, ({ view }) => view)
  const nodes = Array.flatMap(views, (view) => view.nodes)
  const lines = [
    `ComfyUI ${version}: ${templates} templates, with ${drawables.length - templates} subgraphs in them`,
    `nodes: ${nodes.length}`,
    `widgets: ${Array.flatMap(nodes, (node) => widgetsOf(node)).length}`,
    `links: ${Array.flatMap(views, (view) => view.links).length}`,
    `groups: ${Array.flatMap(views, (view) => view.groups).length}`,
    ...section(
      "Widgets that only Nodes 2.0 has an editor for",
      // The widgets that a subgraph's node shows are those of the nodes in it.
      Array.flatMap(nodes, (node) => (node.kind === "Node" ? editorsOf(node) : []))
    ),
    ...section(
      "Classes that ComfyUI does not define",
      Array.flatMap(views, ({ guessed }) => guessed)
    ),
    ...section(
      "Classes that a file has other values for than they have widgets",
      Array.flatMap(views, ({ unfit }) => unfit)
    )
  ]
  return `${Array.join(lines, "\n")}\n`
}

for (const version of Recording.recorded) {
  layer(Fonts.layer.pipe(Layer.merge(Recording.layer(version)), Layer.provideMerge(NodeServices.layer)))(
    `ComfyUI ${version} gallery, drawn`,
    (it) => {
      it.effect(
        "has all that is in every template, in both looks",
        ({ expect }) =>
          Effect.gen(function* () {
            const recording = yield* Recording.Recording
            const objectInfo = yield* Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(yield* recording.objectInfo)
            const specs = NodeSpec.fromObjectInfo(objectInfo)
            const templates = yield* recording.templates
            const drawables = Array.flatten(
              yield* Effect.forEach(templates, (template) => drawablesOf(template, specs))
            )
            const problems = yield* Effect.forEach(drawables, (each) =>
              Effect.forEach(Record.toEntries(looks), ([called, look]) =>
                Effect.map(WorkflowImage.scene(each.view, { look, frame: Frame.none }), (scene) =>
                  Array.map(problemsOf(each, scene), (problem) => `${each.name}, ${called}: ${problem}`)
                )
              )
            )
            assert.deepStrictEqual(Array.flatten(Array.flatten(problems)), [])
            const some = Array.filter(drawables, (_, index) => index % every === 0)
            const misplaced = yield* Effect.forEach(some, (each) =>
              Effect.forEach(Record.toEntries(layouts), ([called, layout]) =>
                Effect.gen(function* () {
                  const view = yield* WorkflowImage.place(each.view, { layout, frame: Frame.none })
                  const scene = yield* WorkflowImage.scene(view, { frame: Frame.none })
                  return Array.map(
                    problemsOf({ ...each, view }, scene),
                    (problem) => `${each.name}, ${called}: ${problem}`
                  )
                })
              )
            )
            assert.deepStrictEqual(Array.flatten(Array.flatten(misplaced)), [])
            const report = reportOf(version, templates.length, drawables)
            yield* Effect.promise(() =>
              expect(report).toMatchFileSnapshot(`./__snapshots__/gallery-drawing-${version}.txt`)
            )
          }),
        { timeout: 120_000 }
      )
    }
  )
}
