import { Backdrop, Frame, Theme, WorkflowImage, WorkflowView } from "../../src/draw/index.ts"
import * as Png from "@effect-diagram/render/Png"
import type * as Scene from "@effect-diagram/scene/Scene"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Option, Predicate, Record, String } from "effect"
import { Samples } from "../../src/testing/index.ts"
import { Env, viewOf } from "./samples.ts"

const size = Frame.sizes.og

const isImage = (mark: Scene.Mark): mark is Scene.Image => Predicate.isTagged(mark, "Image")
const isRect = (mark: Scene.Mark): mark is Scene.Rect => Predicate.isTagged(mark, "Rect")
const isPath = (mark: Scene.Mark): mark is Scene.Path => Predicate.isTagged(mark, "Path")

const fillOf = ({ defs }: Scene.Scene, mark: Scene.Mark | undefined) =>
  Record.get(defs?.fills ?? {}, mark?.paint?.fill ?? "")

// The box of a mark that has one.
const boxOf = (mark: Scene.Mark | undefined): Option.Option<Scene.Rect | Scene.Image> =>
  mark !== undefined && (isRect(mark) || isImage(mark)) ? Option.some(mark) : Option.none()

// Whether a mark goes over all of the picture.
const covers = (mark: Scene.Mark | undefined) =>
  Option.exists(
    boxOf(mark),
    ({ height, width, x, y }) => x <= 0 && y <= 0 && x + width >= size.width && y + height >= size.height
  )

const blurs = (svg: string) => Array.fromIterable(String.matchAll(svg, /<feGaussianBlur/g)).length

const pictureOf = (data: string): WorkflowView.Picture => ({ mime: "image/png", data, width: 30, height: 40 })

const sampler = viewOf(Samples.txt2imgEditor)

// A picture that is loaded, and saved again.
const loadAndSave = {
  nodes: [
    { id: 1, type: "LoadImage", pos: [0, 0], outputs: [{ name: "IMAGE", type: "IMAGE", links: [1] }] },
    { id: 2, type: "SaveImage", pos: [400, 0], inputs: [{ name: "images", type: "IMAGE", link: 1 }] }
  ],
  links: [[1, 1, 0, 2, 0, "IMAGE"]]
} as const

const drawn = Effect.fnUntraced(function* (
  backdrop: Frame.WindowOptions["backdrop"],
  view?: WorkflowView.WorkflowView,
  theme?: Theme.Theme
) {
  const frame = Frame.window({ title: "fox", backdrop })
  return yield* WorkflowImage.scene(view ?? (yield* sampler), { size, theme, frame })
})

// The images that are behind the window.
const imagesBehind = (view: WorkflowView.WorkflowView, pictures: Readonly<Record<string, WorkflowView.Picture>>) =>
  Effect.map(drawn(Backdrop.picture(), WorkflowView.withPictures(view, pictures)), ({ marks }) =>
    Array.filter(
      Array.filter(marks, (mark) => isImage(mark)),
      (mark) => covers(mark)
    )
  )

// The colors of a gradient behind the window, each with its place.
const stopsOf = Effect.fnUntraced(function* (backdrop?: Frame.WindowOptions["backdrop"], theme?: Theme.Theme) {
  const scene = yield* drawn(backdrop, undefined, theme)
  const fill = Option.getOrUndefined(fillOf(scene, scene.marks[0]))
  return Predicate.isTagged(fill, "LinearGradient") ? Array.map(fill.stops, ({ color, offset }) => [color, offset]) : []
})

layer(Env)("Backdrop", (it) => {
  it.effect("goes over all of the picture, but for none", () =>
    Effect.gen(function* () {
      for (const each of [
        Backdrop.picture(),
        Backdrop.aurora(),
        Backdrop.gradient(),
        Backdrop.dots,
        Backdrop.blueprint
      ]) {
        for (const theme of [Theme.dark, Theme.light]) {
          assert.isTrue(covers((yield* drawn(each, undefined, theme)).marks[0]))
        }
      }
      for (const nothing of [Backdrop.none, Backdrop.gradient([]), []]) {
        assert.isFalse(Array.some((yield* drawn(nothing)).marks, (mark) => covers(mark)))
      }
    })
  )

  it.effect("spreads the colors of a gradient evenly, the theme's unless given", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* stopsOf(["red"]), [["red", 0]])
      assert.deepStrictEqual(yield* stopsOf(Backdrop.gradient(["red", "lime", "blue"])), [
        ["red", 0],
        ["lime", 0.5],
        ["blue", 1]
      ])
      for (const theme of [Theme.dark, Theme.light]) {
        const { IMAGE, MODEL } = theme.slots
        assert.deepStrictEqual(yield* stopsOf(undefined, theme), [
          [MODEL, 0],
          [IMAGE, 1]
        ])
      }
    })
  )

  it.effect("has the lights of an aurora take turns with the colors given", () =>
    Effect.gen(function* () {
      const scene = yield* drawn(Backdrop.aurora(["red", "blue"]))
      const lights = Array.flatMap(scene.marks, (mark) => {
        const fill = Option.getOrUndefined(fillOf(scene, mark))
        return Predicate.isTagged(fill, "RadialGradient")
          ? [Array.dedupe(Array.map(fill.stops, ({ color }) => color))]
          : []
      })
      assert.deepStrictEqual(lights, [["red"], ["blue"], ["red"], ["blue"]])
    })
  )

  it.effect("puts the lines of a blueprint along the sides of the window", () =>
    Effect.gen(function* () {
      const scene = yield* drawn(Backdrop.blueprint)
      const { canvas } = Frame.window({ title: "fox" }).framing.arrange({ width: 400, height: 300 }, Option.some(size))
      assert.isAbove(canvas.x, 0)
      const across = Array.flatMap(scene.marks, (mark) => {
        const [x1, y1, , , , , x2, y2] = isPath(mark) ? (mark.outline.contours[0]?.points ?? []) : []
        return y1 === 0 && y2 === size.height && x1 === x2 ? [x1] : []
      })
      const [left = 0, right = 0] = across
      assert.lengthOf(across, 2)
      const isEdge = (mark: Scene.Mark) =>
        Option.exists(boxOf(mark), ({ width, x }) => x === left && x + width === right)
      assert.isTrue(Array.some(scene.marks, (mark) => isEdge(mark)))
    })
  )

  it.effect("shows the picture that ends the workflow, before one that goes into it", () =>
    Effect.gen(function* () {
      const view = yield* viewOf(loadAndSave)
      const [given, made] = [pictureOf("Z2l2ZW4="), pictureOf("bWFkZQ==")]
      const behind = (pictures: Readonly<Record<string, WorkflowView.Picture>>) => imagesBehind(view, pictures)
      const [both] = yield* behind({ "1": given, "2": made })
      assert.include(both?.href, made.data)
      const [only] = yield* behind({ "1": given })
      assert.include(only?.href, given.data)
      assert.deepStrictEqual(yield* behind({}), [])
      // In its own shape, whatever that of the picture is.
      assert.approximately((only?.width ?? 0) / (only?.height ?? 1), 30 / 40, 1e-9)
      const plain = yield* drawn(Backdrop.picture(Backdrop.gradient(["red"])), view)
      assert.isTrue(Option.exists(fillOf(plain, plain.marks[0]), (fill) => Predicate.isTagged(fill, "LinearGradient")))
    })
  )

  it.effect("does not take a loaded picture for the result when nothing links to it", () =>
    Effect.gen(function* () {
      const pictures = { "1": pictureOf("Z2l2ZW4="), "2": pictureOf("bWFkZQ==") }
      // As `EditorWorkflow.pick` leaves them when what was between them is not in the part.
      const [load, save] = loadAndSave.nodes
      const apart = yield* viewOf({
        nodes: [load, { ...save, inputs: [{ name: "images", type: "IMAGE", link: null }] }],
        links: []
      })
      const [behind] = yield* imagesBehind(apart, pictures)
      assert.include(behind?.href, pictures["2"].data)
    })
  )

  it.effect("leaves out the picture of a collapsed node, which the drawing does not show", () =>
    Effect.gen(function* () {
      const [load, save] = loadAndSave.nodes
      const view = yield* viewOf({ ...loadAndSave, nodes: [load, { ...save, flags: { collapsed: true } }] })
      const scene = yield* drawn(Backdrop.picture(), WorkflowView.withPictures(view, { "2": pictureOf("bWFkZQ==") }))
      assert.isFalse(Array.some(scene.marks, (mark) => isImage(mark)))
      assert.isTrue(Option.exists(fillOf(scene, scene.marks[0]), (fill) => Predicate.isTagged(fill, "LinearGradient")))
    })
  )

  it.effect("has nothing see-through around the window when the picture is", () =>
    Effect.gen(function* () {
      const view = yield* viewOf(loadAndSave)
      const scene = yield* drawn(Backdrop.picture(), WorkflowView.withPictures(view, { "2": pictureOf("bWFkZQ==") }))
      const [ground, image] = scene.marks
      assert.isTrue(Option.exists(fillOf(scene, ground), (fill) => Predicate.isTagged(fill, "LinearGradient")))
      assert.isTrue(covers(ground) && image !== undefined && isImage(image) && covers(image))
    })
  )

  it.effect("blurs the picture at a small size for a PNG, which has every pixel of its own", () =>
    Effect.gen(function* () {
      const view = yield* viewOf({ nodes: [{ id: 9, type: "SaveImage", size: [300, 300] }] })
      const bytes = yield* WorkflowImage.png(view, { size: { width: 300, height: 200 }, scale: 1 })
      const picture = Option.getOrThrow(WorkflowView.picture(bytes))
      const { rasterize } = yield* Png.Rasterizer
      const asked: Array<string> = []
      const png = yield* WorkflowImage.png(WorkflowView.withPictures(view, { "9": picture }), {
        size,
        scale: 1,
        embed: false,
        frame: Frame.window({ backdrop: Backdrop.picture() })
      }).pipe(
        Effect.provideService(Png.Rasterizer, {
          rasterize: (svg, options) => {
            asked.push(svg)
            return rasterize(svg, options)
          }
        })
      )
      const { height, width } = Option.getOrThrow(WorkflowView.picture(png))
      assert.deepStrictEqual([width, height], [size.width, size.height])
      const [first = "", second = "", ...others] = asked
      assert.deepStrictEqual(others, [])
      assert.include(first, 'width="150" height="79"')
      assert.include(first, "<feGaussianBlur")
      assert.include(second, 'width="1200" height="630"')
      // The shadows of the window and of its node, and no other.
      const plain = yield* WorkflowImage.svg(view, { size, embed: false })
      assert.strictEqual(blurs(second), blurs(plain))
    })
  )
})
