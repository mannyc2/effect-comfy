/**
 * A workflow as an image to share.
 *
 * `png` and `svg` draw the view of a workflow (`WorkflowView.make`): without
 * options, the way ComfyUI's Nodes 2.0 shows it, in the dark theme, in a window
 * on a colored backdrop. The image holds the workflow too, so that it opens
 * when the file is dropped on ComfyUI's editor. `scene` gives the drawing
 * itself, an effect-diagram scene, to put in a diagram or a film of your own.
 * `place` is the part of the work that finds where the nodes go.
 *
 * @since 0.0.5
 */
import * as Png from "@effect-diagram/render/Png"
import * as Svg from "@effect-diagram/render/Svg"
import * as Geometry from "@effect-diagram/scene/Geometry"
import * as Scene from "@effect-diagram/scene/Scene"
import * as Text from "@effect-diagram/text/Text"
import { Array, Effect, type FileSystem, Layer, Option, type Path, Result, Schema, String } from "effect"
import { escapeMatches } from "../internal/invisible.ts"
import * as PngMetadata from "../workflow/PngMetadata.ts"
import * as Fonts from "./Fonts.ts"
import * as Frame from "./Frame.ts"
import { arrange, canvasFills, drawCanvas, drawWorkflow } from "./internal/compose.ts"
import { isPanel } from "./internal/names.ts"
import { laidOut } from "./internal/layout/view.ts"
import * as Pen from "./internal/pen.ts"
import { softened } from "./internal/soften.ts"
import * as Typeset from "./internal/typeset.ts"
import * as Layout from "./Layout.ts"
import * as Look from "./Look.ts"
import * as Theme from "./Theme.ts"
import { type Picture, WidgetKind, type WorkflowView } from "./WorkflowView.ts"

/**
 * How a workflow is drawn.
 *
 * - `layout`: `Layout.saved` unless given, with the nodes where they are in the
 *   view. `Layout.tidy` is the easiest to read, and there are more.
 * - `look`: `Look.nodes2` unless given; `Look.classic` is the other.
 * - `theme`: `Theme.dark` unless given.
 * - `frame`: `Frame.window()` unless given.
 * - `size`: the size of the picture, such as one of `Frame.sizes`, in which the
 *   workflow is scaled to fit. Without one the picture is as large as the
 *   workflow needs.
 * - `scale`: how many pixels a PNG has to each of these, along both sides, 2
 *   unless given. It has fewer where it would otherwise have more than 24
 *   million or be longer than 8,000.
 * - `embed`: whether a file holds the workflow itself too, `true` unless
 *   given. Prompts, file names and whatever else the workflow has in it then
 *   travel with the image.
 *
 * @since 0.0.5
 * @category models
 */
export interface Options {
  readonly layout?: Layout.Layout | undefined
  readonly look?: Look.Look | undefined
  readonly theme?: Theme.Theme | undefined
  readonly frame?: Frame.Frame | undefined
  readonly size?: Frame.Size | undefined
  readonly scale?: number | undefined
  readonly embed?: boolean | undefined
}

/**
 * The workflow cannot be drawn: a typeface or the rasterizer does not load, a
 * PNG is to show a picture that is not a PNG, JPEG or GIF itself, or the picture
 * would have no size, or be too long and thin for a PNG.
 *
 * @since 0.0.5
 * @category errors
 */
export class DrawFailed extends Schema.TaggedError<DrawFailed, { readonly brand: unique symbol }>()("DrawFailed", {
  reason: Schema.String
}) {
  /**
   * @since 0.0.5
   */
  override get message(): string {
    return `The workflow cannot be drawn: ${this.reason}`
  }
}

const failed = ({ reason }: Png.PngError | Text.FontError): DrawFailed => new DrawFailed({ reason })

// The most pixels a PNG has, on its longer side and in all, so that it can
// still be posted and opened.
const LONGEST = 8000
const MOST = 24_000_000

// The shape of picture that a workflow is laid out for when none is asked for.
const natural: Frame.Size = { width: 1600, height: 1000 }

// The picture that the workflow made: one on a node that takes something in, as
// those that save or preview do and those that load do not, and of these one that
// feeds no other. A drawing of a part of a workflow has cut links, so what feeds
// nothing there may still be what was loaded. A collapsed node shows no picture.
const resultOf = ({ links, nodes }: WorkflowView): Option.Option<Picture> => {
  const feeding = new Set(Array.map(links, ({ from }) => from.nodeId))
  const shown = Array.flatMap(nodes, ({ collapsed, id, inputs, widgets }) =>
    Array.filterMap(collapsed ? [] : widgets, ({ kind }) =>
      WidgetKind.$is("Picture")(kind)
        ? Result.succeed({
            picture: kind.picture,
            made: Array.some(inputs, ({ widget }) => Option.isNone(widget)),
            last: !feeding.has(id)
          })
        : Result.failVoid
    )
  )
  const made = Array.filter(shown, (each) => each.made)
  const from = Array.isReadonlyArrayNonEmpty(made) ? made : shown
  return Option.map(
    Option.orElse(
      Array.findFirst(from, ({ last }) => last),
      () => Array.head(from)
    ),
    ({ picture }) => picture
  )
}

// How many pixels of a PNG there are to one of its scene, along each side.
const sharpness = ({ height, width }: Frame.Size, { scale = 2 }: Options): number =>
  Math.min(scale, LONGEST / Math.max(width, height), Math.sqrt(MOST / (width * height)))

/**
 * Whether a PNG can show this picture, which takes a PNG, JPEG or GIF. An SVG
 * shows any.
 *
 * **Example** (Telling which pictures to convert first)
 *
 * ```ts import.meta.vitest
 * import { WorkflowImage } from "effect-comfy/draw"
 *
 * WorkflowImage.fitsPng({ mime: "image/jpeg", data: "", width: 64, height: 48 }) // => true
 * WorkflowImage.fitsPng({ mime: "image/webp", data: "", width: 64, height: 48 }) // => false
 * ```
 *
 * @since 0.0.5
 * @category predicates
 */
export const fitsPng = ({ mime }: Picture): boolean =>
  mime === "image/png" || mime === "image/jpeg" || mime === "image/gif"

/**
 * The view with its nodes, links and groups where the `layout` of the options
 * has them, for a picture with the rest of the options. The other functions do
 * this themselves. It is for a caller that draws one layout more than once, with
 * `Layout.saved`, or wants to know where things are.
 *
 * **Example** (Drawing one layout in two themes)
 *
 * ```ts import.meta.vitest
 * import { NodeServices } from "@effect/platform-node"
 * import { Effect } from "effect"
 * import { Fonts, Layout, Theme, WorkflowImage, WorkflowView } from "effect-comfy/draw"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const drawn = Effect.gen(function* () {
 *   const view = yield* WorkflowView.make(yield* EditorWorkflow.decode(Samples.txt2imgEditor), {})
 *   const placed = yield* WorkflowImage.place(view, { layout: Layout.tidy })
 *   return yield* Effect.forEach([Theme.dark, Theme.light], (theme) => WorkflowImage.scene(placed, { theme }))
 * })
 * const scenes = await Effect.runPromise(drawn.pipe(Effect.provide(Fonts.layer), Effect.provide(NodeServices.layer)))
 *
 * scenes[0].width === scenes[1].width // => true
 * ```
 *
 * @since 0.0.7
 * @category drawing
 */
export const place = Effect.fnUntraced(function* (
  view: WorkflowView,
  { frame = Frame.window(), layout = Layout.saved, look = Look.nodes2, size, theme = Theme.dark }: Options
): Effect.fn.Return<WorkflowView, DrawFailed, Text.Fonts> {
  if (layout.style === "Saved") {
    return view
  }
  const pen = Pen.make(yield* Effect.mapError(Typeset.measure, (error) => failed(error)))
  const room = Option.some(size ?? natural)
  return laidOut(view, layout.style, {
    painter: look.painter,
    theme,
    pen,
    scaleFor: (box) => frame.framing.arrange(box, room).scale
  })
})

/**
 * A workflow as an effect-diagram scene.
 *
 * **Example** (Finding a node in the drawing)
 *
 * ```ts import.meta.vitest
 * import { NodeServices } from "@effect/platform-node"
 * import { Array, Effect } from "effect"
 * import { Fonts, Frame, WorkflowImage, WorkflowView } from "effect-comfy/draw"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const drawn = Effect.gen(function* () {
 *   const view = yield* WorkflowView.make(yield* EditorWorkflow.decode(Samples.txt2imgEditor), {})
 *   return yield* WorkflowImage.scene(view, { size: Frame.sizes.og, frame: Frame.window({ title: "Fox" }) })
 * })
 * const scene = await Effect.runPromise(drawn.pipe(Effect.provide(Fonts.layer), Effect.provide(NodeServices.layer)))
 *
 * scene.width // => 1200
 * Array.some(scene.marks, ({ part }) => part === "node-3") // => true
 * ```
 *
 * @since 0.0.5
 * @category drawing
 */
export const scene = Effect.fnUntraced(function* (
  view: WorkflowView,
  options: Options = {}
): Effect.fn.Return<Scene.Scene, DrawFailed, Text.Fonts> {
  if (options.scale !== undefined && !(options.scale > 0 && Number.isFinite(options.scale))) {
    return yield* new DrawFailed({ reason: `scale must be a positive number, not ${options.scale}` })
  }
  const { frame = Frame.window(), look = Look.nodes2, size, theme = Theme.dark } = options
  const { framing } = frame
  const { painter } = look
  const pen = Pen.make(yield* Effect.mapError(Typeset.measure, (error) => failed(error)))
  const arranged = arrange(yield* place(view, options), painter, (text, type) => pen.width(text, type))
  const { bounds } = arranged
  const stage = framing.arrange(bounds, Option.fromUndefinedOr(size))
  // A file can have its nodes anywhere.
  if (!(Math.min(stage.width, stage.height) > 0 && Number.isFinite(stage.width * stage.height))) {
    return yield* new DrawFailed({ reason: `no picture is ${stage.width} by ${stage.height} pixels` })
  }
  const { canvas, scale } = stage
  // The workflow in the middle of the canvas.
  const to = {
    x: canvas.x + canvas.width / 2 - (bounds.x + bounds.width / 2) * scale,
    y: canvas.y + canvas.height / 2 - (bounds.y + bounds.height / 2) * scale,
    scale
  }
  const window = {
    x: (canvas.x - to.x) / scale,
    y: (canvas.y - to.y) / scale,
    width: canvas.width / scale,
    height: canvas.height / scale
  }
  const isDrawable = Array.every([scale, to.x, to.y], (each) => Number.isFinite(each)) && Geometry.isFiniteBox(window)
  if (!isDrawable || Math.min(scale, window.width, window.height) <= 0) {
    return yield* new DrawFailed({ reason: "its nodes are too far apart to fit in a picture" })
  }
  framing.draw(pen, theme, stage, {
    result: resultOf(view),
    canvas: () =>
      pen.group({ to }, () => drawCanvas(pen, theme, window, scale * Math.min(1, sharpness(stage, options)))),
    nodes: () => pen.group({ to }, () => drawWorkflow(pen, painter, theme, arranged))
  })
  const { effects, fills, groups, marks } = pen.drawing()
  return Scene.modify(Scene.empty(stage.width, stage.height), () => ({
    marks,
    groups,
    title: "ComfyUI workflow",
    description: `Nodes: ${Array.join(
      Array.filterMap(view.nodes, (node) => (isPanel(node) ? Result.failVoid : Result.succeed(node.title))),
      ", "
    )}`,
    defs: {
      fills: { ...canvasFills(theme), ...fills },
      effects: { shadow: { _tag: "Blur", radius: painter.blur }, ...effects }
    }
  }))
})

/**
 * A workflow as a PNG.
 *
 * **Example** (Drawing a PNG that opens as its workflow)
 *
 * ```ts import.meta.vitest
 * import { NodeServices } from "@effect/platform-node"
 * import { Effect, Option } from "effect"
 * import { Frame, Look, WorkflowImage, WorkflowView } from "effect-comfy/draw"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow, PngMetadata } from "effect-comfy/workflow"
 *
 * const drawn = Effect.gen(function* () {
 *   const view = yield* WorkflowView.make(yield* EditorWorkflow.decode(Samples.txt2imgEditor), {})
 *   return yield* WorkflowImage.png(view, { look: Look.classic, size: Frame.sizes.og, scale: 1 })
 * })
 * const bytes = await Effect.runPromise(
 *   drawn.pipe(Effect.provide(WorkflowImage.layer), Effect.provide(NodeServices.layer))
 * )
 *
 * const held = Effect.runSync(PngMetadata.text(bytes, "workflow"))
 * Option.map(held, (text) => JSON.parse(text)) // => Option.some(Samples.txt2imgEditor)
 * ```
 *
 * @since 0.0.5
 * @category drawing
 */
export const png = Effect.fnUntraced(function* (
  view: WorkflowView,
  options: Options = {}
): Effect.fn.Return<Uint8Array, DrawFailed, Png.Rasterizer | Text.Fonts> {
  const others = Array.filter(view.nodes, ({ widgets }) =>
    Array.some(widgets, ({ kind }) => WidgetKind.$is("Picture")(kind) && !fitsPng(kind.picture))
  )
  if (Array.isReadonlyArrayNonEmpty(others)) {
    const ids = Array.map(others, ({ id }) => id)
    return yield* new DrawFailed({
      reason:
        `a PNG shows pictures that are a PNG, JPEG or GIF themselves, which the one for node ${Array.join(ids, ", ")} ` +
        "is not. Convert it, or draw an SVG"
    })
  }
  const drawn = yield* scene(view, options)
  const scale = sharpness(drawn, options)
  if (Math.min(drawn.width, drawn.height) * scale < 1) {
    return yield* new DrawFailed({
      reason:
        `a PNG of it would be less than a pixel ${drawn.width < drawn.height ? "wide" : "high"}, as when one node is ` +
        "far away from the others. Give the picture a size, or draw an SVG"
    })
  }
  const bytes = yield* softened(drawn, scale).pipe(
    Effect.flatMap((ready) => Png.write(ready, { scale, background: "transparent" })),
    Effect.mapError((error) => failed(error))
  )
  // What the rasterizer gives is a PNG.
  return options.embed === false ? bytes : yield* Effect.orDie(PngMetadata.embed(bytes, { workflow: view.workflow }))
})

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

// A face for Chinese, Japanese or Korean is 20 MB and more, too large to put in
// every SVG, so whoever looks at one sees such text in a face of their own.
const withoutLarge = (fonts: Text.Fonts["Service"]): Text.Fonts["Service"] => ({
  ...fonts,
  inline: (font) =>
    font.family === Fonts.wide || font.family === Fonts.korean ? Effect.succeed(font) : fonts.inline(font)
})

/**
 * A workflow as an SVG that needs no other file: its typefaces and pictures
 * are in it.
 *
 * **Example** (Drawing an SVG that keeps the workflow to itself)
 *
 * ```ts import.meta.vitest
 * import { NodeServices } from "@effect/platform-node"
 * import { Effect, String } from "effect"
 * import { Fonts, WorkflowImage, WorkflowView } from "effect-comfy/draw"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const drawn = Effect.gen(function* () {
 *   const view = yield* WorkflowView.make(yield* EditorWorkflow.decode(Samples.txt2imgEditor), {})
 *   return yield* WorkflowImage.svg(view, { embed: false })
 * })
 * const text = await Effect.runPromise(drawn.pipe(Effect.provide(Fonts.layer), Effect.provide(NodeServices.layer)))
 *
 * String.includes(text, "KSampler") // => true
 * String.includes(text, "<metadata>") // => false
 * ```
 *
 * @since 0.0.5
 * @category drawing
 */
export const svg = Effect.fnUntraced(function* (
  view: WorkflowView,
  options: Options = {}
): Effect.fn.Return<string, DrawFailed, Text.Fonts> {
  const drawn = yield* scene(view, options)
  const written = yield* Svg.writeSelfContained(drawn, { background: "transparent" }).pipe(
    Effect.updateService(Text.Fonts, (fonts) => withoutLarge(fonts)),
    Effect.mapError((error) => failed(error))
  )
  // Where typefaces are fully hinted, as in a bare Linux container, a browser
  // otherwise puts each letter on a whole pixel, which leaves uneven spaces in
  // text as small as this.
  const text = String.replace(written, "<svg ", '<svg text-rendering="geometricPrecision" ')
  if (options.embed === false) {
    return text
  }
  // Where ComfyUI's SaveSVG puts it. Nothing in it may end the CDATA early, and
  // XML has no place at all for two characters that JSON has.
  const json = yield* Effect.orDie(encodeJson({ workflow: view.workflow }))
  const held = `<metadata><![CDATA[${escapeMatches(json, /((?<=\]\])>|[\u{fffe}\u{ffff}])/u)}]]></metadata>`
  const end = Option.getOrElse(String.lastIndexOf(text, "</svg>"), () => text.length)
  return `${String.slice(text, 0, end)}${held}</svg>`
})

/**
 * What `png` needs, with the typefaces of `Fonts.layerWith`.
 *
 * @since 0.0.5
 * @category layers
 */
export const layerWith = (
  given: Fonts.Files
): Layer.Layer<Png.Rasterizer | Text.Fonts, DrawFailed, FileSystem.FileSystem | Path.Path> =>
  Layer.mergeAll(Png.layerWasm, Fonts.layerWith(given)).pipe(
    Layer.catch((error) => Layer.effectContext(Effect.fail(failed(error))))
  )

/**
 * What `png` and `svg` need: the typefaces this package brings, and resvg to
 * draw with.
 *
 * @since 0.0.5
 * @category layers
 */
export const layer: Layer.Layer<Png.Rasterizer | Text.Fonts, DrawFailed, FileSystem.FileSystem | Path.Path> = layerWith(
  Fonts.noFiles
)
