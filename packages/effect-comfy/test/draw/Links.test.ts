import { Frame, Look, WorkflowImage, WorkflowView } from "../../src/draw/index.ts"
import * as Geometry from "@effect-diagram/scene/Geometry"
import type * as Scene from "@effect-diagram/scene/Scene"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Option, Order, Predicate, String } from "effect"
import { drawn as marksOf, Env, specsOf, textsOf, viewOf } from "./samples.ts"

interface Target {
  readonly id: number
  readonly pos: readonly [number, number]
}

// A loader whose VAE goes to a decoder at each of these places, by a link with
// the decoder's id.
const fanOut = (targets: ReadonlyArray<Target>, extra: object) => ({
  nodes: [
    {
      id: 1,
      type: "VAELoader",
      pos: [0, 100],
      size: [200, 60],
      outputs: [{ name: "VAE", type: "VAE", links: Array.map(targets, ({ id }) => id) }]
    },
    ...Array.map(targets, ({ id, pos }) => ({
      id,
      type: "VAEDecode",
      pos,
      size: [200, 60],
      inputs: [{ name: "vae", type: "VAE", link: id }]
    }))
  ],
  links: Array.map(targets, ({ id }) => [id, 1, 0, id, 0, "VAE"]),
  extra
})

const field = (name: string, link: number | null) => ({ name, type: "INT", widget: { name }, link })

const drawn = Effect.fnUntraced(function* (file: object, look = Look.classic, info: object = {}) {
  return yield* marksOf(yield* viewOf(file, specsOf(info)), { look })
})

// The curves in a part of the drawing, each of which is painted twice: a dark
// edge and the link's color over it.
const curvesOf = (marks: ReadonlyArray<Scene.Mark>, part: string): ReadonlyArray<ReadonlyArray<number>> =>
  Array.dedupe(
    Array.flatMap(marks, (mark) =>
      mark.part === part && Predicate.isTagged(mark, "Path")
        ? Array.map(mark.outline.contours, ({ points }) => points)
        : []
    )
  )

// The labels of the links, from top to bottom: the text, and the middle of the label.
const labelsOf = (marks: ReadonlyArray<Scene.Mark>): ReadonlyArray<readonly [text: string, x: number, y: number]> =>
  Array.sortWith(
    Array.flatMap(marks, (mark) =>
      Predicate.isTagged(mark, "Text") && String.startsWith(mark.part ?? "", "link-")
        ? Array.map(mark.lines, (line) => [line, mark.x, mark.y - 4] as const)
        : []
    ),
    ([, , y]) => y,
    Order.Number
  )

layer(Env)("The links of a workflow", (it) => {
  it.effect("bend by a quarter of the way from one socket to the other, however short it is", () =>
    Effect.gen(function* () {
      for (const look of [Look.classic, Look.nodes2]) {
        const [curve = []] = curvesOf(yield* drawn(fanOut([{ id: 2, pos: [240, 100] }], {}), look), "link-2")
        const [x1 = 0, y1 = 0, x2 = 0, y2 = 0, x3 = 0, y3 = 0, x4 = 0, y4 = 0] = curve
        const quarter = Math.hypot(x4 - x1, y4 - y1) / 4
        assert.isBelow(quarter, 30)
        assert.closeTo(x2 - x1, quarter, 0.001)
        assert.closeTo(x4 - x3, quarter, 0.001)
        assert.deepStrictEqual([y2, y3], [y1, y4])
      }
    })
  )

  it.effect("share the way to a dot they share, and leave it in one direction", () =>
    Effect.gen(function* () {
      // One goes on up, the other as far down.
      const targets: ReadonlyArray<Target> = [
        { id: 2, pos: [600, 0] },
        { id: 3, pos: [600, 200] }
      ]
      const marks = yield* drawn(
        fanOut(targets, {
          reroutes: [{ id: 7, pos: [400, 114], linkIds: [2, 3] }],
          linkExtensions: [
            { id: 2, parentId: 7 },
            { id: 3, parentId: 7 }
          ]
        })
      )
      const [first, second] = [curvesOf(marks, "link-2"), curvesOf(marks, "link-3")]
      assert.deepStrictEqual([first.length, second.length], [2, 1])
      const [into = [], up = []] = first
      const [down = []] = second
      // A dot pulls a curve by 20 at most.
      assert.deepStrictEqual(into.slice(-4), [380, 114, 400, 114])
      assert.deepStrictEqual(up.slice(0, 4), [400, 114, 420, 114])
      assert.deepStrictEqual(down.slice(0, 4), [400, 114, 420, 114])
      assert.lengthOf(
        Array.filter(marks, ({ part }) => part === "reroute-7"),
        2
      )
    })
  )

  it.effect("keep a dot and the way to it strong while one of those that share it is", () =>
    Effect.gen(function* () {
      const targets: ReadonlyArray<Target> = [
        { id: 2, pos: [600, 0] },
        { id: 3, pos: [600, 200] }
      ]
      const view = yield* viewOf(
        fanOut(targets, {
          reroutes: [{ id: 7, pos: [400, 114], linkIds: [2, 3] }],
          linkExtensions: [
            { id: 2, parentId: 7 },
            { id: 3, parentId: 7 }
          ]
        }),
        specsOf({})
      )
      // The curves of each link, and the dot's circles, that do not fade.
      const strongIn = (names: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const lit = yield* WorkflowView.withHighlight(view, names)
          const { groups = [], marks } = yield* WorkflowImage.scene(lit, { look: Look.classic, frame: Frame.none })
          const fading = Array.flatMap(groups, ({ id, opacity }) => (opacity === 0.35 ? [id] : []))
          const strong = Array.filter(marks, ({ group }) => group === undefined || !Array.contains(fading, group))
          return [
            curvesOf(strong, "link-2").length,
            curvesOf(strong, "link-3").length,
            Array.filter(strong, ({ part }) => part === "reroute-7").length
          ]
        })
      // The first of the links has the way to the dot.
      assert.deepStrictEqual(yield* strongIn(["1", "3"]), [1, 1, 2])
      assert.deepStrictEqual(yield* strongIn(["1", "2"]), [2, 0, 2])
      assert.deepStrictEqual(yield* strongIn(["2", "3"]), [0, 0, 0])
    })
  )

  it.effect("are all in the drawing, one that runs back too", () =>
    Effect.gen(function* () {
      const file = fanOut([{ id: 2, pos: [-900, 500] }], {})
      for (const look of [Look.classic, Look.nodes2]) {
        const { marks, width } = yield* WorkflowImage.scene(yield* viewOf(file, specsOf({})), {
          look,
          frame: Frame.none
        })
        const [curve = []] = curvesOf(marks, "link-2")
        const { width: reach, x } = Geometry.boxOfFlat(Geometry.flatten(curve, 16)) ?? { x: 0, width: 0 }
        // It leaves its nodes, which are 1100 apart from end to end, on both sides.
        assert.isBelow(x, -900)
        assert.isAbove(x + reach, 200)
        assert.closeTo(width, reach + 80, 1)
      }
    })
  )

  it.effect("end at a label where the class hides the widget that they feed", () =>
    Effect.gen(function* () {
      const inputs = { first: ["INT", {}], secret: ["INT", { hidden: true }], last: ["INT", {}] }
      const Dial = { name: "Dial", input: { required: inputs }, output: [] }
      const file = {
        nodes: [
          { id: 1, type: "Number", pos: [0, 0], size: [200, 60], outputs: [{ name: "INT", type: "INT", links: [5] }] },
          {
            id: 2,
            type: "Dial",
            pos: [400, 0],
            size: [240, 160],
            inputs: [field("first", null), field("secret", 5), field("last", null)],
            widgets_values: [3, 4, 5]
          }
        ],
        links: [[5, 1, 0, 2, 1, "INT"]]
      }
      const textsIn = Effect.fnUntraced(function* (look: Look.Look) {
        const marks = yield* drawn(file, look, { Dial })
        const [curve = []] = curvesOf(marks, "link-5")
        const texts = textsOf(marks, "2")
        const label = Option.getOrThrow(Array.findFirst(texts, ({ text }) => text === "secret"))
        assert.closeTo(curve.at(-1) ?? 0, label.y - 5, 1)
        return Array.map(texts, ({ text }) => text)
      })
      // With the sockets that have no widget, and in the order of the class.
      assert.deepStrictEqual(yield* textsIn(Look.classic), ["Dial", "secret", "first", "3", "last", "5"])
      assert.deepStrictEqual(yield* textsIn(Look.nodes2), ["Dial", "first", "3", "secret", "last", "5"])
    })
  )

  it.effect("show as labels where they are hidden, one for all that leave a socket under one name", () =>
    Effect.gen(function* () {
      const targets: ReadonlyArray<Target> = [
        { id: 2, pos: [600, 0] },
        { id: 3, pos: [600, 200] },
        { id: 4, pos: [600, 400] }
      ]
      const marks = yield* drawn(
        fanOut(targets, {
          linkPresentation: {
            "2": { hidden: true, label: "shared" },
            "3": { hidden: true },
            "4": { hidden: true, label: "shared" }
          }
        })
      )
      const labels = labelsOf(marks)
      assert.deepStrictEqual(
        Array.map(labels, ([text, , y]) => [text, y]),
        [
          ["shared", 14],
          // The nameless one comes first, and the next below it.
          ["VAE", 114],
          ["shared \u{d7}2", 136],
          ["VAE", 214],
          ["shared", 414]
        ]
      )
      // What is left of the links: a line from each socket to its label.
      const lines = Array.flatMap(["link-2", "link-3", "link-4"], (part) => curvesOf(marks, part))
      assert.lengthOf(lines, labels.length)
      assert.isTrue(Array.every(lines, (points) => Math.abs((points.at(-2) ?? 0) - (points[0] ?? 0)) < 20))
    })
  )
})
