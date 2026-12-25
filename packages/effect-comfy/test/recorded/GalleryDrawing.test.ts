/**
 * Every template of ComfyUI's gallery, and what is inside each of its
 * subgraphs, drawn in both looks, and some of them in each layout too. Most
 * templates are the same from one version to the next, and those are drawn once.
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
import {
  Array,
  Cache,
  Context,
  Effect,
  HashMap,
  HashSet,
  Layer,
  Order,
  Predicate,
  Record,
  Schema,
  String
} from "effect"
import { Fonts, Frame, Layout, Look, WorkflowImage, WorkflowView } from "../../src/draw/index.ts"
import * as Names from "../../src/draw/internal/names.ts"
import { EditorWorkflow, NodeSpec } from "../../src/workflow/index.ts"
import * as Recording from "./Recording.ts"

const looks = { classic: Look.classic, nodes2: Look.nodes2 }
const layouts = { tidy: Layout.tidy, steps: Layout.steps, rows: Layout.rows, cards: Layout.cards }

// Finding places takes longer than all else, so each layout gets one drawing in so many, and not
// those that another layout gets.
const every = 60

/** Something to draw, with the text of the file that it is from. */
interface Drawable {
  /** Its version, template and subgraph. */
  readonly name: string
  readonly file: string
  readonly view: WorkflowView.WorkflowView
}

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

// A template as the editor opens it, and each of its subgraphs opened.
const drawablesOf = Effect.fnUntraced(function* (
  name: string,
  workflow: unknown,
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

/** What there is to draw in the gallery of one version. */
interface Gallery {
  readonly templates: number
  readonly drawables: ReadonlyArray<Drawable>
}

const readGallery = Effect.gen(function* () {
  const recording = yield* Recording.Recording
  const specs = NodeSpec.fromObjectInfo(
    yield* Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(yield* recording.objectInfo)
  )
  const templates = yield* recording.templates
  const drawables = yield* Effect.forEach(templates, ({ name, workflow }) =>
    drawablesOf(`${recording.version} ${name}`, workflow, specs)
  )
  return { templates: templates.length, drawables: Array.flatten(drawables) }
})

/** What there is to draw, read from a recording when a test first asks for it, and kept. */
class Galleries extends Context.Service<
  Galleries,
  {
    readonly ofVersion: (version: string) => Effect.Effect<Gallery>
    /** What there is in all versions, with what is the same in several once. */
    readonly distinct: Effect.Effect<ReadonlyArray<Drawable>>
  }
>()("effect-comfy/test/recorded/Galleries") {}

const galleries = Layer.effect(
  Galleries,
  Effect.gen(function* () {
    const read = yield* Cache.make({
      capacity: Recording.recorded.length,
      lookup: (version: string) =>
        Layer.build(Recording.layer(version)).pipe(
          Effect.flatMap((recording) => Effect.provideContext(readGallery, recording)),
          Effect.scoped,
          Effect.orDie
        )
    })
    const ofVersion = (version: string) => Cache.get(read, version)
    const distinct = Effect.map(
      Effect.forEach(Recording.recorded, (version) => ofVersion(version)),
      (all) => {
        const drawables = Array.flatMap(all, (gallery) => gallery.drawables)
        const byView = HashMap.fromIterable(Array.map(drawables, (each) => [each.view, each] as const))
        return Array.sortWith(HashMap.values(byView), ({ name }) => name, Order.String)
      }
    )
    return Galleries.of({ ofVersion, distinct })
  })
)

// What the text of a value that nobody meant to show has in it.
const strays = ["undefined", "NaN", "[object "]

// What is wrong with a drawing of a view.
const problemsOf = ({ file, name, view }: Drawable, scene: Scene.Scene): ReadonlyArray<string> => {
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
  const problems = [
    ...Array.flatMap(view.nodes, ({ id }) => missing(`node-${id}`)),
    ...Array.flatMap(view.links, ({ hidden, id }) => (hidden ? [] : missing(`link-${id}`))),
    ...Array.flatMap(view.groups, ({ index }) => missing(`group-${index}`)),
    ...Array.flatMap(texts, (text) =>
      Array.some(unmeant, (stray) => String.includes(text, stray)) ? [`"${text}" is drawn`] : []
    ),
    ...Array.map(Scene.lint(scene, { checks: ["groups", "ids", "names"] }), ({ message }) => message),
    ...Array.map(Scene.lint({ ...scene, marks: whole }, { checks: ["bounds"] }), ({ message }) => message)
  ]
  return Array.map(problems, (problem) => `${name}: ${problem}`)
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

const reportOf = (version: string, { drawables, templates }: Gallery): string => {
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

layer(galleries.pipe(Layer.merge(Fonts.layer), Layer.provideMerge(NodeServices.layer)))(
  "The recorded galleries, drawn",
  (it) => {
    for (const version of Recording.recorded) {
      it.effect(
        `report what there is to draw in ComfyUI ${version}`,
        ({ expect }) =>
          Effect.gen(function* () {
            const { ofVersion } = yield* Galleries
            const report = reportOf(version, yield* ofVersion(version))
            yield* Effect.promise(() =>
              expect(report).toMatchFileSnapshot(`./__snapshots__/gallery-drawing-${version}.txt`)
            )
          }),
        { timeout: 120_000 }
      )
    }

    for (const [called, look] of Record.toEntries(looks)) {
      it.effect(
        `have all that is in every template, in the look ${called}`,
        () =>
          Effect.gen(function* () {
            const { distinct } = yield* Galleries
            const problems = yield* Effect.forEach(yield* distinct, (each) =>
              Effect.map(WorkflowImage.scene(each.view, { look, frame: Frame.none }), (scene) =>
                problemsOf(each, scene)
              )
            )
            assert.deepStrictEqual(Array.flatten(problems), [])
          }),
        { timeout: 120_000 }
      )
    }

    for (const [nth, [called, layout]] of Record.toEntries(layouts).entries()) {
      it.effect(
        `have all that is in some templates, in the layout ${called}`,
        () =>
          Effect.gen(function* () {
            const { distinct } = yield* Galleries
            const some = Array.filter(yield* distinct, (_, index) => index % every === nth)
            const problems = yield* Effect.forEach(some, (each) =>
              Effect.gen(function* () {
                const view = yield* WorkflowImage.place(each.view, { layout, frame: Frame.none })
                return problemsOf({ ...each, view }, yield* WorkflowImage.scene(view, { frame: Frame.none }))
              })
            )
            assert.deepStrictEqual(Array.flatten(problems), [])
          }),
        { timeout: 120_000 }
      )
    }
  }
)
