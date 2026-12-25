import { Frame, Layout, Look, WorkflowImage, WorkflowView } from "../../src/draw/index.ts"
import * as Geometry from "@effect-diagram/scene/Geometry"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Number, Option, Order, pipe, Predicate, Record, Schema, String } from "effect"
import * as Labels from "../../src/draw/internal/labels.ts"
import { contains } from "../../src/draw/internal/names.ts"
import * as Curves from "../../src/draw/internal/layout/curves.ts"
import { drawn, Env, linesOf, measure, nodeOf, open, specsOf, viewOf } from "./samples.ts"

const layouts = { tidy: Layout.tidy, steps: Layout.steps, rows: Layout.rows, cards: Layout.cards }
const looks = { nodes2: Look.nodes2, classic: Look.classic, overview: Look.overview }

type Edge = readonly [from: number, to: number]

interface Group {
  readonly title: string
  readonly bounding: readonly [x: number, y: number, width: number, height: number]
}

// Nodes with the ids from 1 on, each with an output that these edges lead from
// and an input for each edge that leads to it. They are saved in one row, 300
// apart, or at the places given.
const graph = (
  count: number,
  edges: ReadonlyArray<Edge>,
  {
    at = (id) => [id * 300, 0],
    groups = []
  }: { readonly at?: (id: number) => readonly [number, number]; readonly groups?: ReadonlyArray<Group> } = {}
) => ({
  nodes: Array.map(Array.range(1, count), (id) => ({
    id,
    type: "Step",
    pos: at(id),
    size: [200, 80],
    inputs: Array.getSomes(
      Array.map(edges, ([, to], link) =>
        to === id ? Option.some({ name: `in${link}`, type: "LATENT", link }) : Option.none()
      )
    ),
    outputs: [{ name: "LATENT", type: "LATENT", links: [] }]
  })),
  links: Array.map(edges, ([from, to], link) => [
    link,
    from,
    0,
    to,
    Array.filter(Array.take(edges, link), ([, other]) => other === to).length,
    "LATENT"
  ]),
  groups
})

const chain = (count: number): ReadonlyArray<Edge> => Array.map(Array.range(1, count - 1), (id): Edge => [id, id + 1])

const noSpecs = specsOf({})

// The workflow of a file, placed, with the box of each node in the picture.
const placed = Effect.fnUntraced(function* (file: unknown, options: WorkflowImage.Options) {
  const view = yield* WorkflowImage.place(yield* viewOf(file, noSpecs), options)
  const width = yield* measure
  const { painter } = options.look ?? Look.nodes2
  const nodes = Array.map(view.nodes, (node) => painter.arrange(node, width))
  const boxOf = (id: string) => Option.getOrThrow(Array.findFirst(nodes, ({ node }) => node.id === id)).box
  return { view, nodes, boxOf }
})

// The way of each link of a placed workflow, with the output it comes from.
const pathsOf = ({ nodes, view }: Effect.Success<ReturnType<typeof placed>>) => {
  const socketAt = (side: "inputs" | "outputs", { nodeId, slot }: WorkflowView.End) =>
    pipe(
      Array.findFirst(nodes, ({ node }) => node.id === nodeId),
      Option.flatMap((node) => Array.get(node[side], slot)),
      Option.flatten,
      Option.getOrThrow
    )
  return Array.map(view.links, ({ bends = [], from, to }) => ({
    from: from.nodeId,
    path: Curves.pathBetween(socketAt("outputs", from), socketAt("inputs", to), bends)
  }))
}

const boxesOf = (file: unknown, options: WorkflowImage.Options) =>
  Effect.map(placed(file, options), ({ nodes }) => Array.map(nodes, ({ box }) => box))

const right = ({ width, x }: WorkflowView.Box) => x + width

const overlap = (a: WorkflowView.Box, b: WorkflowView.Box) =>
  a.x < right(b) && b.x < right(a) && a.y < b.y + b.height && b.y < a.y + a.height

// How many columns there are, or rows: the places that do not overlap in one direction.
const bands = (boxes: ReadonlyArray<readonly [start: number, end: number]>): number =>
  Array.reduce(
    Array.sortWith(boxes, ([start]) => start, Order.Number),
    { count: 0, end: -Infinity },
    ({ count, end }, [from, to]) => (from >= end ? { count: count + 1, end: to } : { count, end: Math.max(end, to) })
  ).count

// A text of so many lines.
const text = (count: number) =>
  Array.join(
    Array.makeBy(count, (line) => `line ${line}`),
    "\n"
  )

// Whether a level link 3000 long runs over a box as narrow as a Reroute.
const isOver = (x: number, y: number): boolean =>
  Curves.runsOver(Curves.pathBetween({ x: 0, y: 0 }, { x: 3000, y: 0 }, []), { x, y, width: 75, height: 40 })

const Whole = (most: number) => Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: most }))

// With a picture on its third node.
const pictured = (view: WorkflowView.WorkflowView, data: string) =>
  WorkflowView.withPictures(view, { "3": { mime: "image/png", data, width: 640, height: 480 } })

layer(Env)("Layout", (it) => {
  it.effect("saved leaves a workflow as its author has it, and is what the library draws", () =>
    Effect.gen(function* () {
      const view = yield* viewOf(graph(3, chain(3)))
      assert.deepStrictEqual(yield* WorkflowImage.place(view, { layout: Layout.saved }), view)
      assert.deepStrictEqual(yield* drawn(view, {}), yield* drawn(view, { layout: Layout.saved }))
    })
  )

  it.effect("keeps its places for another picture on a node", () =>
    Effect.gen(function* () {
      const view = yield* viewOf(graph(3, chain(3)))
      for (const look of [Look.nodes2, Look.classic]) {
        const options = { layout: Layout.tidy, look }
        const first = yield* WorkflowImage.place(pictured(view, "AAAA"), options)
        assert.deepStrictEqual(pictured(first, "BBBB"), yield* WorkflowImage.place(pictured(view, "BBBB"), options))
      }
    })
  )

  it.effect("steps has a column for each step", () =>
    Effect.gen(function* () {
      // Two that start, two that take both, and one at the end.
      const edges: ReadonlyArray<Edge> = [
        [1, 3],
        [2, 3],
        [1, 4],
        [2, 4],
        [3, 5],
        [4, 5]
      ]
      const { boxOf } = yield* placed(graph(5, edges), { layout: Layout.steps })
      const columns = Array.map(["1", "2", "3", "4", "5"], (id) => boxOf(id).x)
      const [first = 0, , second = 0, , third = 0] = columns
      assert.deepStrictEqual(columns, [first, first, second, second, third])
      assert.isAbove(second, right(boxOf("1")))
      assert.isAbove(third, right(boxOf("3")))
    })
  )

  it.effect("rows goes on below when a row is full, and tidy where that makes it easier to read", () =>
    Effect.gen(function* () {
      const long = graph(12, chain(12))
      const rowsOf = Effect.fnUntraced(function* (options: WorkflowImage.Options) {
        const { nodes } = yield* placed(long, options)
        return bands(Array.map(nodes, ({ box }) => [box.y, box.y + box.height]))
      })
      assert.strictEqual(yield* rowsOf({ layout: Layout.steps, size: Frame.sizes.vertical }), 1)
      assert.isAbove(yield* rowsOf({ layout: Layout.rows, size: Frame.sizes.slide }), 1)
      assert.isAbove(yield* rowsOf({ layout: Layout.tidy, size: Frame.sizes.vertical }), 2)
    })
  )

  it.effect("rows leads links from one row to the next beside each other, so that they do not cross", () =>
    Effect.gen(function* () {
      // Three chains from node 1 to node 14.
      const chains = Array.flatMap([2, 3, 4], (id): ReadonlyArray<Edge> => [
        [1, id],
        [id, id + 3],
        [id + 3, id + 6],
        [id + 6, id + 9],
        [id + 9, 14]
      ])
      const all = yield* placed(graph(14, chains), { layout: Layout.rows, size: Frame.sizes.square })
      assert.isAbove(bands(Array.map(all.nodes, ({ box }) => [box.y, box.y + box.height])), 3)
      const paths = pathsOf(all)
      const crossing = Array.flatMap(paths, (one, index) =>
        Array.filter(
          Array.drop(paths, index + 1),
          (other) => one.from !== other.from && Curves.areCrossing(one.path, other.path)
        )
      )
      assert.lengthOf(crossing, 0)
    })
  )

  it.effect("cards has the names of the links in place of lines, with a number where outputs share a type", () =>
    Effect.gen(function* () {
      const both = yield* placed(graph(3, [[1, 3], [2, 3]]), { layout: Layout.cards }) // prettier-ignore
      assert.deepStrictEqual(
        Array.map(both.view.links, ({ hidden, name }) => [hidden, name]),
        [
          [true, Option.some("LATENT 1")],
          [true, Option.some("LATENT 2")]
        ]
      )
      const one = yield* placed(graph(3, [[1, 2], [1, 3]]), { layout: Layout.cards }) // prettier-ignore
      assert.deepStrictEqual(
        Array.map(one.view.links, ({ name }) => name),
        [Option.some("LATENT"), Option.some("LATENT")]
      )
    })
  )

  it.effect("leads a link around the nodes that are between its ends", () =>
    Effect.gen(function* () {
      // One link passes four nodes, which in the saved row are all in its way.
      const file = graph(6, [...chain(6), [1, 6]])
      const hits = Effect.fnUntraced(function* (layout: Layout.Layout) {
        const all = yield* placed(file, { layout })
        const { path } = Option.getOrThrow(Array.last(pathsOf(all)))
        return Array.filter(["2", "3", "4", "5"], (id) => Curves.runsOver(path, all.boxOf(id))).length
      })
      assert.isAbove(yield* hits(Layout.saved), 0)
      for (const layout of [Layout.tidy, Layout.steps, Layout.rows]) {
        assert.strictEqual(yield* hits(layout), 0)
      }
    })
  )

  it.effect("tidy has nodes of one class with a node in common above each other, or side by side", () =>
    Effect.gen(function* () {
      // Nodes 2 and 4 feed 5. In the second workflow 4 and 5 feed 6, one of
      // them a column later than the other. In the third 3 feeds 4 and 5.
      const first = graph(5, [[1, 2], [1, 3], [1, 4], [2, 5], [4, 5]]) // prettier-ignore
      const second = graph(6, [[1, 2], [1, 3], [2, 4], [1, 5], [4, 6], [5, 6]]) // prettier-ignore
      const third = graph(6, [[1, 2], [1, 3], [3, 4], [3, 5], [1, 6]]) // prettier-ignore
      const areInLine = Effect.fnUntraced(function* (
        file: unknown,
        ids: readonly [string, string],
        layout: Layout.Layout
      ) {
        const { boxOf } = yield* placed(file, { layout, size: Frame.sizes.og })
        const [one, other] = [boxOf(ids[0]), boxOf(ids[1])]
        return Math.abs(one.x - other.x) < 1 || Math.abs(one.y - other.y) < 1
      })
      const { style } = Layout.tidy
      assert.isTrue(yield* areInLine(first, ["2", "4"], Layout.tidy))
      assert.isTrue(yield* areInLine(second, ["4", "5"], Layout.tidy))
      assert.isTrue(yield* areInLine(third, ["4", "5"], Layout.tidy))
      if (style !== "Saved") {
        const careless: Layout.Layout = { style: { ...style, weights: { ...style.weights, twins: 0 } } }
        assert.isFalse(yield* areInLine(first, ["2", "4"], careless))
        assert.isFalse(yield* areInLine(second, ["4", "5"], careless))
        assert.isFalse(yield* areInLine(third, ["4", "5"], careless))
      }
    })
  )

  it.effect("tidy keeps chains that run beside each other apart and level", () =>
    Effect.gen(function* () {
      // Node 1 feeds three chains of three steps, which all end at node 11.
      const chains = Array.map(Array.range(2, 4), (first) => [first, first + 3, first + 6])
      const edges = Array.flatMap(chains, (ids): ReadonlyArray<Edge> => {
        const all = [1, ...ids, 11]
        return Array.zip(all, Array.drop(all, 1))
      })
      const { boxOf } = yield* placed(graph(11, edges), { layout: Layout.tidy, size: Frame.sizes.og })
      const levels = Array.map(chains, (ids) => Array.dedupe(Array.map(ids, (id) => Math.round(boxOf(`${id}`).y))))
      assert.deepStrictEqual(
        Array.map(levels, (own) => own.length),
        [1, 1, 1]
      )
      assert.strictEqual(new Set(Array.flatten(levels)).size, 3)
    })
  )

  it.effect("puts workflows that share no link where all is largest, in their own order", () =>
    Effect.gen(function* () {
      // Two chains, the second of them saved above the first.
      const edges = [...chain(5), ...Array.map(chain(5), ([from, to]): Edge => [from + 5, to + 5])]
      const file = graph(10, edges, { at: (id) => [id * 300, id > 5 ? -4000 : 0] })
      const boxesIn = (size: Frame.Size) => boxesOf(file, { layout: Layout.tidy, size })
      const wide = yield* boxesIn(Frame.sizes.og)
      const [first, second] = [Array.take(wide, 5), Array.drop(wide, 5)]
      const bottom = Math.max(...Array.map(second, ({ height, y }) => y + height))
      assert.isBelow(bottom, Math.min(...Array.map(first, ({ y }) => y)))
      const beside = yield* boxesOf(
        graph(4, [[1, 2], [3, 4]], { at: (id) => [id * 300, 0] }), // prettier-ignore
        { layout: Layout.steps, size: { width: 4000, height: 300 } }
      )
      assert.strictEqual(bands(Array.map(beside, (box) => [box.x, right(box)])), 4)
    })
  )

  it.effect("tidy puts a group below the one that feeds it, where all is larger so", () =>
    Effect.gen(function* () {
      // Three groups of four steps, one after the other, saved in one long row.
      const groups = Array.makeBy(3, (index): Group => ({
        title: `Part ${index}`,
        bounding: [index * 1200 + 280, -50, 1140, 200]
      }))
      const { view } = yield* placed(graph(12, chain(12), { groups }), {
        layout: Layout.tidy,
        size: Frame.sizes.square
      })
      const boxes = Array.map(view.groups, ({ box }) => box)
      assert.strictEqual(boxes.length, 3)
      for (const [above, below] of Array.zip(boxes, Array.drop(boxes, 1))) {
        assert.strictEqual(below.x, above.x)
        assert.isAtLeast(below.y, above.y + above.height)
      }
    })
  )

  it.effect("cards goes by the size of the text alone, whatever feeds what", () =>
    Effect.gen(function* () {
      const file = graph(9, [[1, 7], [2, 7], [3, 8], [4, 8], [5, 9], [6, 9]]) // prettier-ignore
      // The same nodes, none of which is of the class of another.
      const unlike = {
        ...file,
        nodes: Array.map(file.nodes, (node) => ({ ...node, type: `Step ${node.id}`, title: "Step" }))
      }
      for (const size of Record.values(Frame.sizes)) {
        const options = { layout: Layout.cards, size }
        assert.deepStrictEqual(yield* boxesOf(file, options), yield* boxesOf(unlike, options))
      }
    })
  )

  it.effect("fits the size that is asked for", () =>
    Effect.gen(function* () {
      const shapeOf = Effect.fnUntraced(function* (size: Frame.Size) {
        const { nodes } = yield* placed(graph(9, chain(9)), { layout: Layout.tidy, size })
        const { height, width } = Option.getOrThrow(
          Option.fromUndefinedOr(Geometry.union(Array.map(nodes, ({ box }) => box)))
        )
        return width / height
      })
      assert.isBelow(yield* shapeOf(Frame.sizes.vertical), yield* shapeOf(Frame.sizes.og))
    })
  )

  it.effect("keeps nodes in their groups, a group in another too, and leaves out one that has none", () =>
    Effect.gen(function* () {
      const groups: ReadonlyArray<Group> = [
        { title: "Outer", bounding: [580, -60, 920, 200] },
        { title: "Inner", bounding: [880, -40, 520, 160] },
        { title: "Empty", bounding: [0, 900, 400, 200] }
      ]
      for (const layout of Record.values(layouts)) {
        const { boxOf, view } = yield* placed(graph(6, chain(6), { groups }), { layout })
        const boxes = Array.map(view.groups, ({ box }) => box)
        const [outer, inner] = [Array.getUnsafe(boxes, 0), Array.getUnsafe(boxes, 1)]
        assert.deepStrictEqual(
          Array.map(view.groups, ({ index, title }) => [index, title]),
          [
            [0, "Outer"],
            [1, "Inner"]
          ]
        )
        const holds = (box: WorkflowView.Box) =>
          Array.filter(["1", "2", "3", "4", "5", "6"], (id) => contains(box, boxOf(id)))
        assert.deepStrictEqual(holds(outer), ["2", "3", "4"])
        assert.deepStrictEqual(holds(inner), ["3", "4"])
        assert.isTrue(contains(outer, inner))
      }
    })
  )

  it.effect("makes a node as large as what it says, and shows a note whole", () =>
    Effect.gen(function* () {
      const specs = specsOf({
        Prompt: { name: "Prompt", input: { required: { text: ["STRING", { multiline: true }] } }, output: ["STRING"] }
      })
      const heightOf = Effect.fnUntraced(function* (type: string, value: string, look: Look.Look) {
        const file = { nodes: [{ id: 1, type, pos: [0, 0], size: [900, 900], widgets_values: [value] }], links: [] }
        const view = yield* WorkflowImage.place(yield* viewOf(file, specs), { layout: Layout.tidy, look })
        const width = yield* measure
        return look.painter.arrange(yield* nodeOf(view, "1"), width).box.height
      })
      for (const look of [Look.nodes2, Look.classic]) {
        const [empty, few, long, longer] = yield* Effect.forEach([0, 5, 20, 90], (count) =>
          heightOf("Prompt", text(count), look)
        )
        assert.isBelow(Number.max(empty ?? 0, few ?? 0), 200)
        assert.isBelow(empty ?? 0, few ?? 0)
        assert.strictEqual(long, longer)
        // Markdown goes on in the same line after a single break.
        const paragraphs = String.replaceAll(text(15), "\n", "\n\n")
        assert.isAbove(yield* heightOf("Note", text(20), look), long ?? 0)
        assert.isAbove(yield* heightOf("MarkdownNote", paragraphs, look), long ?? 0)
      }
      const view = yield* viewOf({ nodes: [{ id: 1, type: "Note", widgets_values: [text(20)] }], links: [] })
      assert.include(linesOf(yield* drawn(view, { layout: Layout.tidy })), "line 19")
    })
  )

  it.effect("shows the last line of a text", () =>
    Effect.gen(function* () {
      const specs = specsOf({
        Prompt: { name: "Prompt", input: { required: { text: ["STRING", { multiline: true }] } }, output: [] }
      })
      for (const look of [Look.nodes2, Look.classic]) {
        for (const count of [1, 4, 9]) {
          const file = { nodes: [{ id: 1, type: "Prompt", widgets_values: [text(count)] }], links: [] }
          const scene = yield* WorkflowImage.scene(yield* viewOf(file, specs), { layout: Layout.tidy, look })
          // The baseline of the last line, and the box that the text is cut to.
          const mark = Array.findFirst(
            Array.filter(scene.marks, (each) => Predicate.isTagged(each, "Text")),
            ({ lines }) => Array.contains(lines, `line ${count - 1}`)
          )
          const { font, group, lines, y } = Option.getOrThrow(mark)
          const box = Option.getOrThrow(Array.findFirst(scene.groups ?? [], ({ id }) => id === group)).clip
          const last = y + (lines.length - 1) * font.size * (font.lineHeight ?? 1)
          assert.isTrue(
            box !== undefined && Predicate.isTagged(box, "Rect") && last + 2 <= box.y + box.height,
            `${count} lines`
          )
        }
      }
    })
  )

  it.effect("has no room for what a node does not show", () =>
    Effect.gen(function* () {
      const boxed = { required: { text: ["STRING", { multiline: true }] } }
      const advanced = { required: { count: ["INT", {}], text: ["STRING", { multiline: true, advanced: true }] } }
      const specs = specsOf({
        Prompt: { name: "Prompt", input: boxed, output: ["STRING"] },
        Sampler: { name: "Sampler", input: advanced, output: ["STRING"] }
      })
      const boxOf = Effect.fnUntraced(function* (
        value: string,
        look: Look.Look,
        node: Readonly<Record<string, unknown>>
      ) {
        const file = {
          nodes: [
            { id: 1, widgets_values: [value], ...node },
            { id: 2, type: "Prompt", outputs: [{ name: "STRING", type: "STRING", links: [1] }] }
          ],
          links: [[1, 2, 0, 1, 0, "STRING"]]
        }
        const view = yield* WorkflowImage.place(yield* viewOf(file, specs), { layout: Layout.tidy, look })
        const { height, width } = look.painter.arrange(yield* nodeOf(view, "1"), yield* measure).box
        return { height, width }
      })
      // A text that a link replaces.
      const linked = { type: "Prompt", inputs: [{ name: "text", type: "STRING", widget: { name: "text" }, link: 1 }] }
      for (const look of [Look.nodes2, Look.classic]) {
        const box = yield* boxOf(text(20), look, linked)
        assert.deepStrictEqual(box, yield* boxOf("", look, linked))
        assert.isBelow(box.height, 100)
      }
      // One that Nodes 2.0 keeps folded away.
      const folded = (value: string) => boxOf(value, Look.nodes2, { type: "Sampler", widgets_values: [1, value] })
      assert.deepStrictEqual(yield* folded(text(20)), yield* folded(""))
    })
  )

  it.effect("leaves a 3D view large enough to see", () =>
    Effect.gen(function* () {
      const specs = specsOf({
        Preview3D: { name: "Preview3D", input: { required: { image: ["PREVIEW_3D", {}] } }, output: [] }
      })
      const file = { nodes: [{ id: 1, type: "Preview3D", size: [400, 500] }], links: [] }
      for (const look of [Look.nodes2, Look.classic]) {
        const view = yield* WorkflowImage.place(yield* viewOf(file, specs), { layout: Layout.tidy, look })
        const { widgets } = look.painter.arrange(yield* nodeOf(view, "1"), yield* measure)
        assert.deepStrictEqual(
          Array.map(widgets, ({ box, widget }) => [
            WorkflowView.WidgetKind.$is("Model")(widget.kind),
            box.height >= 200,
            box.width >= 300
          ]),
          [[true, true, true]]
        )
      }
    })
  )

  it.effect("has the panels of a subgraph at its two sides, linked or not", () =>
    Effect.gen(function* () {
      const inner = graph(4, chain(3))
      const editor = yield* open({
        nodes: [{ id: 9, type: "loaders" }],
        links: [],
        definitions: {
          subgraphs: [
            {
              id: "loaders",
              name: "Loaders",
              inputNode: { id: -10, bounding: [0, 0, 120, 60] },
              outputNode: { id: -20, bounding: [2000, 0, 120, 60] },
              inputs: [{ name: "a", type: "LATENT" }],
              outputs: [{ name: "b", type: "LATENT" }],
              nodes: inner.nodes,
              links: inner.links
            }
          ]
        }
      })
      const inside = yield* WorkflowView.makeInside(editor, yield* noSpecs, "Loaders")
      for (const layout of [Layout.tidy, Layout.steps]) {
        const { nodes } = yield* WorkflowImage.place(inside, { layout })
        const sorted = Array.sortWith(nodes, ({ position }) => position.x, Order.Number)
        assert.deepStrictEqual([sorted[0]?.kind, sorted.at(-1)?.kind], ["Inputs", "Outputs"])
      }
    })
  )

  it.effect("keeps the labels of hidden links off the other nodes", () =>
    Effect.gen(function* () {
      // Collapsed, all its links end at one place, with their labels below each other.
      const file = graph(9, [[1, 5], [2, 5], [3, 5], [4, 5], [5, 6], [6, 7], [6, 8], [6, 9]]) // prettier-ignore
      const title = "A title so long that this node is under the labels of the one before it"
      const nodes = Array.map(file.nodes, (node) =>
        node.id === 5 ? { ...node, flags: { collapsed: true } } : node.id === 6 ? { ...node, title } : node
      )
      for (const look of [Look.nodes2, Look.classic]) {
        const { nodes: all, view } = yield* placed(
          { ...file, nodes },
          { layout: Layout.cards, look, size: Frame.sizes.vertical }
        )
        const socketOf = ({ nodeId, slot }: WorkflowView.End, side: "inputs" | "outputs") =>
          Option.getOrThrow(
            Option.flatten(
              Option.flatMap(
                Array.findFirst(all, ({ node }) => node.id === nodeId),
                (each) => Array.get(each[side], slot)
              )
            )
          )
        const wires = Array.map(view.links, (link) => ({
          link,
          from: socketOf(link.from, "outputs"),
          to: socketOf(link.to, "inputs")
        }))
        for (const label of Labels.labelsOf(wires, yield* measure)) {
          for (const { box, node } of all) {
            assert.isFalse(
              node.id !== label.end.nodeId && overlap(Labels.boxOf(label), box),
              `${label.text}, ${node.id}`
            )
          }
        }
      }
    })
  )

  it("sees that a long straight link runs over a narrow node", () => {
    // The points that the curve is made of are up to 300 apart.
    assert.isTrue(Array.every(Array.range(1, 28), (step) => isOver(step * 100, -20)))
    assert.isFalse(Array.some(Array.range(1, 28), (step) => isOver(step * 100, 10)))
  })

  it.effect("has room for a title and what is beside it", () =>
    Effect.gen(function* () {
      const title = "A title that is longer than all else in the node"
      const file = { nodes: [{ id: 1, type: "Step", title, mode: 4, flags: { pinned: true } }], links: [] }
      const view = yield* viewOf(file, noSpecs)
      for (const look of [Look.nodes2, Look.classic]) {
        const lines = linesOf(yield* drawn(view, { layout: Layout.tidy, look }))
        assert.isTrue(Array.some(lines, (line) => String.startsWith(line, title)))
      }
    })
  )

  it.effect("draws a workflow without nodes, and one whose links go round", () =>
    Effect.gen(function* () {
      for (const layout of Record.values(layouts)) {
        yield* drawn(yield* viewOf({ nodes: [], links: [] }), { layout })
        const round = yield* placed(graph(3, [[1, 2], [2, 3], [3, 1], [2, 2]]), { layout }) // prettier-ignore
        assert.strictEqual(round.view.links.length, 4)
      }
    })
  )

  // Groups around each other are each laid out, so that a hundred around ten
  // nodes took half a minute, and two hundred all memory.
  it.effect("leaves a workflow as it was saved that is too large to lay out, but for cards", () =>
    Effect.gen(function* () {
      const around = Array.makeBy(200, (index) => ({
        title: `Group ${index}`,
        bounding: [250 - index * 20, -80 - index * 40, 3300 + index * 40, 260 + index * 80] as const
      }))
      for (const file of [graph(501, chain(501)), graph(10, chain(10), { groups: around })]) {
        const options = { size: Frame.sizes.og }
        const asSaved = yield* boxesOf(file, { ...options, layout: Layout.saved })
        assert.deepStrictEqual(yield* boxesOf(file, { ...options, layout: Layout.tidy }), asSaved)
        assert.notDeepEqual(yield* boxesOf(file, { ...options, layout: Layout.cards }), asSaved)
      }
    })
  )

  // Seen to fail when a group had no height for its title, and when one in another
  // stayed behind as the outer one was placed.
  it.effect.prop(
    "puts nothing over anything else, whatever the workflow",
    {
      nodes: Schema.Array(Schema.Tuple([Whole(12), Whole(8)])).check(Schema.isMinLength(1), Schema.isMaxLength(9)),
      edges: Schema.Array(Schema.Tuple([Whole(8), Whole(8)])).check(Schema.isMaxLength(12)),
      groups: Schema.Array(Schema.Tuple([Whole(12), Whole(8), Whole(10), Whole(8)])).check(Schema.isMaxLength(4)),
      layout: Schema.Literals(["tidy", "steps", "rows", "cards"]),
      look: Schema.Literals(["nodes2", "classic", "overview"])
    },
    ({ edges, groups, layout, look, nodes: places }) =>
      Effect.gen(function* () {
        const count = places.length
        const file = graph(
          count,
          // An input takes one link, and `graph` makes one for each.
          Array.map(edges, ([from, to]): Edge => [(from % count) + 1, (to % count) + 1]),
          {
            at: (id) => {
              const [x, y] = Option.getOrElse(Array.get(places, id - 1), () => [0, 0] as const)
              return [x * 100, y * 100]
            },
            groups: Array.map(groups, ([x, y, width, height], index) => ({
              title: `Group ${index}`,
              bounding: [x * 100 - 50, y * 100 - 50, width * 100 + 100, height * 100 + 100]
            }))
          }
        )
        const { nodes, view } = yield* placed(file, { layout: layouts[layout], look: looks[look] })
        assert.strictEqual(nodes.length, count)
        const [bodies, frames] = [Array.map(nodes, ({ box }) => box), Array.map(view.groups, ({ box }) => box)]
        assert.isTrue(Array.every([...bodies, ...frames], (box) => Geometry.isFiniteBox(box)))
        for (const [index, box] of bodies.entries()) {
          assert.isFalse(Array.some(Array.drop(bodies, index + 1), (other) => overlap(box, other)))
          assert.isTrue(Array.every(frames, (frame) => contains(frame, box) || !overlap(frame, box)))
        }
        for (const [index, box] of frames.entries()) {
          assert.isTrue(
            Array.every(
              Array.drop(frames, index + 1),
              (other) => contains(box, other) || contains(other, box) || !overlap(box, other)
            )
          )
        }
      }),
    { arbitrary: { runs: 150 }, timeout: 60_000 }
  )
})
