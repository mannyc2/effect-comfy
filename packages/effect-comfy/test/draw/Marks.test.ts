import { Frame, Look, Theme, WorkflowImage, WorkflowView } from "../../src/draw/index.ts"
import type * as Scene from "@effect-diagram/scene/Scene"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Option, Order, Predicate, Record, String } from "effect"
import { Samples } from "../../src/testing/index.ts"
import { drawn, Env, linesOf, measure, nodeOf, specsOf, viewOf } from "./samples.ts"

// ComfyUI's ModelSamplingFlux, two of whose inputs are advanced, a class with
// nothing to fold, and a subgraph.
const number = (name: string, more: object = {}) => [name, ["FLOAT", { default: 1, step: 0.01, ...more }]] as const
const classes = specsOf({
  ModelSamplingFlux: {
    name: "ModelSamplingFlux",
    input: {
      required: {
        model: ["MODEL", {}],
        ...Record.fromEntries([
          number("max_shift", { advanced: true }),
          number("base_shift", { advanced: true }),
          number("width"),
          number("height")
        ])
      }
    },
    output: ["MODEL"]
  },
  Plain: { name: "Plain", input: {}, output: ["MODEL"] }
})
const subgraph = { id: "loads", name: "Load it", nodes: [], outputs: [{ name: "IMAGE", type: "IMAGE" }] }

// One node with its title bar at the top left, which can have failed.
const one = Effect.fnUntraced(function* (node: object, { failed = false }: { readonly failed?: boolean } = {}) {
  const view = yield* viewOf(
    { nodes: [{ id: 1, pos: [0, 30], ...node }], definitions: { subgraphs: [subgraph] } },
    classes
  )
  return failed ? WorkflowView.withFailure(view, "1") : view
})

const arranged = Effect.fnUntraced(function* (view: WorkflowView.WorkflowView, look: Look.Look) {
  return look.painter.arrange(yield* nodeOf(view, "1"), yield* measure)
})

type Shape = readonly [x: number, y: number, width: number, height: number]

// The boxes with this fill, also those with a radius for each corner.
const filled = (marks: ReadonlyArray<Scene.Mark>, fill: string): ReadonlyArray<Shape> =>
  Array.flatMap(marks, (mark): ReadonlyArray<Shape> => {
    if (mark.paint?.fill !== fill) {
      return []
    }
    if (Predicate.isTagged(mark, "Rect")) {
      return [[mark.x, mark.y, mark.width, mark.height]]
    }
    if (!Predicate.isTagged(mark, "Path")) {
      return []
    }
    const points = Array.flatMap(mark.outline.contours, (contour) => Array.chunksOf(contour.points, 2))
    const [xs, ys] = [Array.map(points, ([x]) => x), Array.map(points, ([, y = 0]) => y)]
    const [left, top] = [Math.min(...xs), Math.min(...ys)]
    return [[left, top, Math.max(...xs) - left, Math.max(...ys) - top]]
  })

// The red lines around a node that failed in the classic look: where each is,
// its radius, how wide it is and how strong.
const linesAround = Effect.fnUntraced(function* (node: object) {
  const marks = yield* drawn(yield* one(node, { failed: true }), { look: Look.classic })
  return Array.flatMap(marks, (mark) =>
    Predicate.isTagged(mark, "Rect") && mark.paint?.stroke === "#ee0000"
      ? [[mark.x, mark.y, mark.width, mark.height, mark.radius, mark.paint.strokeWidth, mark.paint.opacity]]
      : []
  )
})

// What the tabs under a node say in Nodes 2.0.
const tabsOf = Effect.fnUntraced(function* (node: object, options?: { readonly failed: boolean }) {
  const lines = linesOf(yield* drawn(yield* one({ size: [300, 200], ...node }, options), { look: Look.nodes2 }))
  return Array.filter(lines, (line) => /^(?:Error|Enter|Show|Hide)/u.test(line))
})

layer(Env)("a node that failed", (it) => {
  it.effect("has two red lines around it in the classic look, and a subgraph around it one", () =>
    Effect.gen(function* () {
      const size = [200, 100]
      assert.deepStrictEqual(yield* linesAround({ type: "Plain", size }), [
        [-12, -12, 224, 154, 20, 10, 0.8],
        [-6, -6, 212, 142, 14, 3, 0.8]
      ])
      assert.deepStrictEqual(yield* linesAround({ type: "loads", size }), [[-12, -12, 224, 154, 20, 10, 0.8]])
    })
  )

  // As measured in the editor.
  it.effect("has a red line around it in Nodes 2.0, and a tab under it beside the one it has otherwise", () =>
    Effect.gen(function* () {
      const file = { type: "ModelSamplingFlux", size: [260, 160] }
      const plain = yield* one(file)
      const failed = yield* one(file, { failed: true })
      assert.strictEqual((yield* arranged(plain, Look.nodes2)).box.height, 190)
      assert.strictEqual((yield* arranged(failed, Look.nodes2)).box.height, 190)
      const marks = yield* drawn(failed, { look: Look.nodes2 })
      const { failed: red, header } = Theme.dark.nodes2
      assert.deepStrictEqual(filled(marks, red), [
        [-4, 146, 134, 48],
        [-4, -4, 268, 174]
      ])
      assert.deepStrictEqual(filled(marks, header), [
        [110, 146, 154, 48],
        [0, 0, 260, 166]
      ])
      assert.deepStrictEqual(filled(yield* drawn(plain, { look: Look.nodes2 }), red), [])
      const light = yield* drawn(failed, { look: Look.nodes2, theme: Theme.light })
      assert.lengthOf(filled(light, Theme.light.nodes2.failed), 2)
    })
  )

  it.effect("says so in Nodes 2.0 beside what else its tab offers", () =>
    Effect.gen(function* () {
      const flux = { type: "ModelSamplingFlux" }
      assert.deepStrictEqual(yield* tabsOf(flux), ["Show advanced inputs"])
      assert.deepStrictEqual(yield* tabsOf(flux, { failed: true }), ["Error", "Show advanced"])
      assert.deepStrictEqual(yield* tabsOf({ ...flux, showAdvanced: true }), ["Hide advanced inputs"])
      assert.deepStrictEqual(yield* tabsOf({ ...flux, showAdvanced: true }, { failed: true }), [
        "Error",
        "Hide advanced"
      ])
      assert.deepStrictEqual(yield* tabsOf({ type: "loads" }), ["Enter subgraph"])
      assert.deepStrictEqual(yield* tabsOf({ type: "loads" }, { failed: true }), ["Error", "Enter"])
      assert.deepStrictEqual(yield* tabsOf({ type: "Plain" }), [])
      assert.deepStrictEqual(yield* tabsOf({ type: "Plain" }, { failed: true }), ["Error"])
      // A Reroute has only the line around it.
      const marks = yield* drawn(yield* one({ type: "Reroute" }, { failed: true }), { look: Look.nodes2 })
      assert.deepStrictEqual(linesOf(marks), [])
      assert.lengthOf(filled(marks, Theme.dark.nodes2.failed), 1)
    })
  )
})

interface Saved {
  readonly type: string
  readonly title?: string
  readonly mode?: number
  readonly showAdvanced?: boolean
}

layer(Env)("a collapsed node in Nodes 2.0", (it) => {
  // As measured in the editor, whose letters are whole pixels wide there: a long
  // title is a little narrower. One that failed or is unfolded is not cut at 225.
  it.effect("is as wide as its title, what it says of its mode and the tab under it need", () =>
    Effect.gen(function* () {
      const long = "whose title is much longer than a collapsed node is wide"
      const flux = { type: "ModelSamplingFlux" }
      const cases: ReadonlyArray<readonly [node: Saved, failed: boolean, width: number, height: number]> = [
        [{ type: "loads" }, false, 126, 52],
        [{ type: "loads", mode: 2 }, false, 164, 52],
        [{ type: "loads" }, true, 140, 52],
        [{ type: "loads", title: `A subgraph ${long}` }, false, 225, 52],
        [{ type: "loads", title: `A subgraph ${long}` }, true, 442, 52],
        [flux, false, 172, 28],
        [flux, true, 172, 52],
        [{ ...flux, showAdvanced: true }, false, 172, 52],
        [{ ...flux, showAdvanced: true }, true, 178, 52],
        [{ ...flux, showAdvanced: true, title: "ab" }, false, 162, 52],
        [{ ...flux, mode: 4, title: "ab" }, false, 159, 28],
        [{ ...flux, title: `A node ${long}` }, false, 225, 28],
        [{ ...flux, title: `A node ${long}`, showAdvanced: true }, false, 417, 52],
        [{ type: "Note" }, false, 87, 28],
        [{ type: "Note" }, true, 140, 52]
      ]
      for (const [node, failed, width, height] of cases) {
        const view = yield* one({ flags: { collapsed: true }, ...node }, { failed })
        const { box } = yield* arranged(view, Look.nodes2)
        const about = `${node.type} "${node.title ?? ""}", ${width} wide${failed ? ", failed" : ""}`
        assert.closeTo(box.width, width, width * 0.02, about)
        assert.strictEqual(box.height, height, about)
      }
    })
  )
})

// Where a text begins that is drawn once.
const startOf = (marks: ReadonlyArray<Scene.Mark>, text: string) =>
  Array.flatMap(marks, (mark) => (Predicate.isTagged(mark, "Text") && Array.contains(mark.lines, text) ? [mark.x] : []))

const pinned = { pinned: true }

const collapsedWidth = Effect.fnUntraced(function* (own: object, flags: object = {}) {
  const view = yield* one({ type: "Plain", ...own, flags: { collapsed: true, ...flags } })
  return (yield* arranged(view, Look.nodes2)).box.width
})

// The title of a node in the classic look, and all that is on a collapsed one.
const titleOf = Effect.fnUntraced(function* (own: object, flags: object) {
  return linesOf(yield* drawn(yield* one({ type: "Plain", ...own, flags }), { look: Look.classic }))
})

layer(Env)("a pinned node", (it) => {
  // As measured in the editor: the pin has a square of 16 by 16.
  it.effect("has a pin at the end of its title bar in Nodes 2.0, for which its title and its mode make way", () =>
    Effect.gen(function* () {
      const node = { type: "Plain", title: "A title that is long enough to be cut", mode: 4 }
      const free = yield* drawn(yield* one(node), { look: Look.nodes2 })
      const view = yield* one({ ...node, flags: pinned })
      const fixed = yield* drawn(view, { look: Look.nodes2 })
      const { box } = yield* arranged(view, Look.nodes2)
      assert.deepStrictEqual(filled(free, "#fd9903"), [])
      const [left, top, width, height] = Option.getOrThrow(Array.head(filled(fixed, "#fd9903")))
      assert.isAtLeast(left, box.width - 24)
      assert.isAtMost(left + width, box.width - 8)
      assert.isAtLeast(top, 6)
      assert.isAtMost(top + height, 22)
      const [before = 0] = startOf(free, "Bypassed")
      assert.deepStrictEqual(startOf(fixed, "Bypassed"), [before - 20])
      const [title = "", shorter = ""] = Array.map([free, fixed], (marks) =>
        Array.join(
          Array.filter(linesOf(marks), (line) => String.startsWith(line, "A title")),
          ""
        )
      )
      assert.isBelow(shorter.length, title.length)
    })
  )

  it.effect("is as much wider in Nodes 2.0 while it is collapsed", () =>
    Effect.gen(function* () {
      assert.closeTo(yield* collapsedWidth({}, pinned), (yield* collapsedWidth({})) + 20, 1e-9)
      const long = { title: "A title that is much longer than a collapsed node is wide" }
      assert.strictEqual(yield* collapsedWidth(long, pinned), 225)
    })
  )

  it.effect("has the pin after its title in the classic look, as far as there is room for it", () =>
    Effect.gen(function* () {
      const pin = "\u{1f4cc}"
      assert.deepStrictEqual(yield* titleOf({ size: [200, 100] }, pinned), ["Plain", pin, "MODEL"])
      // A collapsed one shows twenty characters, of which the pin is one.
      const flags = { collapsed: true, ...pinned }
      assert.deepStrictEqual(yield* titleOf({ title: "Nineteen characters" }, flags), ["Nineteen characters", pin])
      assert.deepStrictEqual(yield* titleOf({ title: "Twenty characters, !" }, flags), ["Twenty characters, !"])
    })
  )
})

// Where the badge with a node's id is: its right edge, its top and its height.
const badgeOf = Effect.fnUntraced(function* (node: object, look: Look.Look, options?: { readonly failed: boolean }) {
  const { badge } = yield* arranged(WorkflowView.withIds(yield* one(node, options)), look)
  return Option.map(badge, ({ height, width, x, y }) => [x + width, y, height])
})

const sizeIn = (view: WorkflowView.WorkflowView, look: Look.Look) =>
  Effect.map(WorkflowImage.scene(view, { frame: Frame.none, look }), ({ height, width }) => [width, height])

layer(Env)("the id of a node", (it) => {
  it.effect("is on a badge above the right end of its title bar", () =>
    Effect.gen(function* () {
      const node = { type: "Plain", size: [200, 100] }
      assert.deepStrictEqual(yield* badgeOf(node, Look.classic), Option.some([198, -22, 20]))
      assert.deepStrictEqual(yield* badgeOf(node, Look.nodes2), Option.some([200, -24, 20]))
      // It makes way for the line around one that failed.
      assert.deepStrictEqual(yield* badgeOf(node, Look.nodes2, { failed: true }), Option.some([200, -28, 20]))
      assert.deepStrictEqual(yield* badgeOf({ type: "Reroute" }, Look.classic), Option.some([73, -22, 20]))
      assert.deepStrictEqual(yield* badgeOf({ type: "Reroute" }, Look.nodes2), Option.none())
    })
  )

  it.effect("has the colors the theme has for it in the classic look, and fades with a node that does not run", () =>
    Effect.gen(function* () {
      const view = WorkflowView.withIds(yield* one({ type: "Plain", mode: 2 }))
      const theme = yield* Theme.fromFile({
        id: "mine",
        colors: { litegraph_base: { BADGE_BG_COLOR: "#123456", BADGE_FG_COLOR: "#fedcba" } }
      })
      const marks = yield* drawn(view, { look: Look.classic, theme })
      const paints = Array.flatMap(marks, ({ paint }) =>
        paint?.fill === "#123456" || paint?.fill === "#fedcba" ? [[paint.fill, paint.opacity]] : []
      )
      assert.deepStrictEqual(paints, [
        ["#123456", 0.4],
        ["#fedcba", 0.4]
      ])
      assert.include(linesOf(marks), "#1")
    })
  )

  it.effect("is in the drawing, and so is all that is around a node", () =>
    Effect.gen(function* () {
      const node = { type: "Plain", size: [200, 100] }
      const [plain, failed] = [yield* one(node), yield* one(node, { failed: true })]
      // 40 on every side.
      assert.deepStrictEqual(yield* sizeIn(plain, Look.classic), [280, 210])
      assert.deepStrictEqual(yield* sizeIn(WorkflowView.withIds(plain), Look.classic), [280, 232])
      assert.deepStrictEqual(yield* sizeIn(failed, Look.classic), [314, 244])
      assert.deepStrictEqual(yield* sizeIn(WorkflowView.withIds(plain), Look.nodes2), [280, 234])
      assert.deepStrictEqual(yield* sizeIn(failed, Look.nodes2), [288, 218])
    })
  )
})

const reroute = (properties: object, type: string, more: object = {}) => ({
  type: "Reroute",
  size: [225, 60],
  outputs: [{ name: type, type, links: null }],
  properties,
  ...more
})

// What a Reroute says of a type, and its size.
const shownAs = Effect.fnUntraced(function* (properties: object, type: string) {
  const { outputs, size } = yield* nodeOf(yield* one(reroute(properties, type)), "1")
  const { x, y } = Option.getOrThrow(size)
  return [outputs[0]?.label, Math.round(x * 10) / 10, y]
})

layer(Env)("a Reroute", (it) => {
  // The editor gives it this size whatever its file has.
  it.effect("says the type of what runs through it only when it was asked to, and is as wide as that takes", () =>
    Effect.gen(function* () {
      const asked = { showOutputText: true }
      assert.deepStrictEqual(yield* shownAs({}, "MODEL"), ["", 75, 26])
      assert.deepStrictEqual(yield* shownAs({ showOutputText: false }, "MODEL"), ["", 75, 26])
      assert.deepStrictEqual(yield* shownAs(asked, "CLIP"), ["CLIP", 75, 26])
      assert.deepStrictEqual(yield* shownAs(asked, "MODEL"), ["MODEL", 82, 26])
      assert.deepStrictEqual(yield* shownAs(asked, "CONDITIONING"), ["CONDITIONING", 140.8, 26])
    })
  )

  it.effect("shows that in both looks, and fades when it does not run", () =>
    Effect.gen(function* () {
      const view = yield* one(reroute({ showOutputText: true }, "MODEL", { mode: 2 }))
      for (const look of [Look.classic, Look.nodes2]) {
        assert.deepStrictEqual(linesOf(yield* drawn(view, { look })), ["MODEL"])
      }
      const { groups = [] } = yield* WorkflowImage.scene(view, { frame: Frame.none, look: Look.nodes2 })
      assert.isTrue(Array.some(groups, ({ opacity }) => opacity === 0.5))
    })
  )
})

layer(Env)("a highlight", (it) => {
  // The parts of a drawing that are in what fades, and those that are not, and
  // whether all of the first is painted before the rest.
  const layersOf = Effect.fnUntraced(function* (view: WorkflowView.WorkflowView, look: Look.Look) {
    const { groups = [], marks } = yield* WorkflowImage.scene(view, { frame: Frame.none, look })
    const fading = Array.flatMap(groups, ({ id, opacity }) => (opacity === 0.35 ? [id] : []))
    const isFaded = (group: string | undefined): boolean =>
      group !== undefined &&
      (Array.contains(fading, group) ||
        isFaded(Array.findFirst(groups, ({ id }) => id === group).pipe(Option.getOrThrow).parent))
    const shown = Array.map(
      Array.filter(marks, ({ part }) => part !== "canvas"),
      ({ group, part }, index) => ({ index, part: part ?? "", faded: isFaded(group) })
    )
    const [strong, faded] = [Array.filter(shown, (each) => !each.faded), Array.filter(shown, (each) => each.faded)]
    const partsOf = (all: typeof shown) => Array.sort(Array.dedupe(Array.map(all, ({ part }) => part)), Order.String)
    return {
      groups: fading.length,
      faded: partsOf(faded),
      strong: partsOf(strong),
      isUnder: Array.every(faded, ({ index }) => index < (strong[0]?.index ?? Infinity))
    }
  })

  it.effect("fades the rest as one, under what is to stand out", () =>
    Effect.gen(function* () {
      const view = yield* viewOf({ ...Samples.txt2imgEditor, groups: [{ title: "All", bounding: [0, 0, 1500, 900] }] })
      const lit = yield* WorkflowView.withHighlight(view, ["KSampler", "4"])
      for (const look of [Look.classic, Look.nodes2]) {
        assert.deepStrictEqual(yield* layersOf(lit, look), {
          groups: 1,
          faded: [
            "group-0",
            ...Array.map([2, 3, 4, 5, 6, 7, 8, 9], (id) => `link-${id}`),
            ...Array.map([5, 6, 7, 8, 9], (id) => `node-${id}`)
          ],
          strong: ["link-1", "node-3", "node-4"],
          isUnder: true
        })
        const { faded, groups } = yield* layersOf(view, look)
        assert.deepStrictEqual([faded, groups], [[], 0])
      }
    })
  )
})
