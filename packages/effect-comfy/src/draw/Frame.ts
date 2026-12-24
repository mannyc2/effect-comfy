/**
 * What a drawn workflow is shown in: `window`, a window with a title bar on a
 * colored backdrop, the way screenshots of code are shared, `none`, just the
 * canvas, or `transparent`, not even that.
 *
 * @since 0.0.5
 */
import * as Viewport from "@effect-diagram/scene/Viewport"
import { Option, Predicate } from "effect"
import type { Framing } from "./internal/frame.ts"
import * as Icons from "./internal/icons.ts"
import { readableScale } from "./internal/layout/cost.ts"
import { ellipsized } from "./internal/pen.ts"
import * as Backdrop from "./Backdrop.ts"

/**
 * A width and a height in pixels.
 *
 * @since 0.0.5
 * @category models
 */
export interface Size {
  readonly width: number
  readonly height: number
}

/**
 * The sizes that places to share an image ask for: `og` for the preview of a
 * link, `square` and `vertical` for a post, `landscape` for a video and `slide`
 * for a talk.
 *
 * @since 0.0.5
 * @category sizes
 */
export const sizes: Readonly<Record<"og" | "square" | "landscape" | "vertical" | "slide", Size>> = {
  og: Viewport.og(),
  square: Viewport.square(),
  landscape: Viewport.landscape(),
  vertical: Viewport.vertical(),
  slide: Viewport.slide()
}

/**
 * A way to show a drawn workflow.
 *
 * @since 0.0.5
 * @category models
 */
export interface Frame {
  /** @internal */
  readonly framing: Framing
}

// The room a frame leaves around the workflow, in units: canvas on every side,
// backdrop around that, and a bar above the canvas, which is as wide as `least`
// or more.
interface Room {
  readonly margin: number
  readonly padding: number
  readonly bar: number
  readonly least: number
  /** Whether someone chose the padding, which then stays as it is. */
  readonly isAsked: boolean
}

// A small workflow is not blown up further than this in a large picture.
const MOST = 1.5

// The least of the room around a workflow that is left when its labels are small.
const LEAST = 0.5

const arranged =
  ({ bar, isAsked, least, margin, padding }: Room): Framing["arrange"] =>
  (content, size) => {
    const around = 2 * (margin + padding)
    const unit = Option.match(size, {
      onNone: () => Math.min(4, Math.max(1, Math.max(content.width, content.height) / 1600)),
      // At least half of a picture of any shape is for the workflow.
      onSome: ({ height, width }) =>
        Math.min(
          Math.sqrt(width * height) / 1100,
          width / Math.max(2 * around, least + 2 * padding),
          height / (2 * (around + bar))
        )
    })
    const top = Math.round(bar * unit)
    // The room around gives way to labels that would be too small to read with it.
    const fixed = isAsked ? 2 * padding * unit : 0
    const kept = Option.match(size, {
      onNone: () => 1,
      onSome: ({ height, width }) => {
        const left = Math.min(
          width - fixed - readableScale * content.width,
          height - top - fixed - readableScale * content.height
        )
        return Math.max(LEAST, Math.min(1, left / (around * unit - fixed)))
      }
    })
    const inside = margin * unit * kept
    const outside = padding * unit * (isAsked ? 1 : kept)
    const both = 2 * (inside + outside)
    const scale = Option.match(size, {
      onNone: () => 1,
      onSome: ({ height, width }) =>
        Math.min(MOST, (width - both) / content.width, (height - both - top) / content.height)
    })
    const width = Math.ceil(Math.max(content.width * scale + 2 * inside, least * unit))
    const height = Math.ceil(content.height * scale + 2 * inside)
    const whole = Option.getOrElse(size, () => ({
      width: width + 2 * Math.round(outside),
      height: height + top + 2 * Math.round(outside)
    }))
    return {
      ...whole,
      canvas: {
        x: Math.round((whole.width - width) / 2),
        y: Math.round((whole.height - height - top) / 2) + top,
        width,
        height
      },
      scale,
      unit
    }
  }

const bare: Framing = {
  arrange: (content, size) => {
    const stage = arranged({ margin: 40, padding: 0, bar: 0, least: 0, isAsked: true })(content, size)
    return { ...stage, canvas: { x: 0, y: 0, width: stage.width, height: stage.height } }
  },
  draw: (_pen, _theme, _stage, { canvas, nodes }) => {
    canvas()
    nodes()
  }
}

/**
 * Just the canvas, out to the edges of the picture.
 *
 * @since 0.0.5
 * @category frames
 */
export const none: Frame = { framing: bare }

/**
 * Just the nodes, with their links and groups, on nothing: for a page or a
 * slide that has a background of its own.
 *
 * @since 0.0.5
 * @category frames
 */
export const transparent: Frame = { framing: { ...bare, draw: (_pen, _theme, _stage, { nodes }) => nodes() } }

// The shadow of a window: close to it, and far below it, as from two lights.
const shadows = [
  { down: 3, blur: 5, alpha: 0.28 },
  { down: 24, blur: 28, alpha: 0.42 }
]

/**
 * What `window` shows: `title` on a tab at the left of its bar, `caption` at
 * the right, and no bar without either. `backdrop` is what the window stands on:
 * one of `Backdrop`'s, or colors for `Backdrop.gradient`, an empty list for
 * none. Without it, it goes from the color of the theme's MODEL wires to that of
 * its IMAGE wires. `padding` is how far it goes around the window, in a picture
 * of about 1200 by 1000 and in proportion in others. Without it that is 64, and
 * down to 32 where the labels of the nodes would be too small to read otherwise.
 *
 * @since 0.0.5
 * @category models
 */
export interface WindowOptions {
  readonly title?: string | undefined
  readonly caption?: string | undefined
  readonly backdrop?: Backdrop.Backdrop | ReadonlyArray<string> | undefined
  readonly padding?: number | undefined
}

/**
 * A window on a colored backdrop, with the workflow's name on a tab the way
 * ComfyUI's own window has it.
 *
 * **Example** (A window with a title and a caption, on one color)
 *
 * ```ts import.meta.vitest
 * import { NodeServices } from "@effect/platform-node"
 * import { Effect, String } from "effect"
 * import { Fonts, Frame, WorkflowImage, WorkflowView } from "effect-comfy/draw"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const drawn = Effect.gen(function* () {
 *   const view = yield* WorkflowView.make(yield* EditorWorkflow.decode(Samples.txt2imgEditor), {})
 *   const frame = Frame.window({ title: "Cat in a hat", caption: "20 steps", backdrop: ["#1f2937"] })
 *   return yield* WorkflowImage.svg(view, { frame })
 * })
 * const svg = await Effect.runPromise(drawn.pipe(Effect.provide(Fonts.layer), Effect.provide(NodeServices.layer)))
 *
 * String.includes(svg, "20 steps") // => true
 * ```
 *
 * @since 0.0.5
 * @category frames
 */
export const window = ({ backdrop, caption = "", padding, title = "" }: WindowOptions = {}): Frame => {
  const bar = title === "" && caption === "" ? 0 : 46
  const radius = 14
  const { painting } = Predicate.hasProperty(backdrop, "painting") ? backdrop : Backdrop.gradient(backdrop)
  const framing: Framing = {
    arrange: arranged({
      margin: 40,
      padding: Math.max(0, padding ?? 64),
      bar,
      least: bar === 0 ? 0 : 360,
      isAsked: padding !== undefined
    }),
    draw: (pen, theme, { canvas, height, unit, width }, layers) => {
      const { icon, panel, raised, rule, value } = theme.nodes2
      const top = canvas.y - Math.round(bar * unit)
      const box = { x: canvas.x, y: top, width: canvas.width, height: canvas.y + canvas.height - top }
      const middle = (top + canvas.y) / 2
      painting(pen, { width, height, window: box, unit, theme, result: layers.result })
      for (const { alpha, blur, down } of shadows) {
        pen.box({ ...box, y: box.y + down * unit }, radius * unit, {
          fill: `rgba(0,0,0,${alpha})`,
          effect: pen.effect({ _tag: "Blur", radius: blur * unit })
        })
      }
      pen.box(box, radius * unit, { fill: panel })
      pen.group({ clip: box, radius: radius * unit }, () => {
        layers.canvas()
        layers.nodes()
        if (bar === 0) {
          return
        }
        pen.box({ ...box, height: canvas.y - top }, 0, { fill: panel })
        pen.line(
          [
            { x: box.x, y: canvas.y },
            { x: box.x + box.width, y: canvas.y }
          ],
          { stroke: rule, strokeWidth: unit }
        )
        const small = { size: 13 * unit, color: icon }
        const inset = 10 * unit
        const captionWidth = caption === "" ? 0 : Math.min(pen.width(caption, small), box.width / 2) + 2 * inset
        if (caption !== "") {
          const shown = ellipsized(caption, box.width / 2, (part) => pen.width(part, small))
          pen.text({ x: box.x + box.width - 1.6 * inset, y: middle + 4.6 * unit }, shown, small, "end")
        }
        if (title !== "") {
          const type = { size: 13.5 * unit, color: value, weight: 500 }
          const beside = 36 * unit
          const shown = ellipsized(title, box.width - captionWidth - 2 * inset - beside, (part) =>
            pen.width(part, type)
          )
          const tab = {
            x: box.x + inset * 0.8,
            y: middle - 15 * unit,
            width: pen.width(shown, type) + beside + 4 * unit,
            height: 30 * unit
          }
          pen.box(tab, 8 * unit, { fill: raised })
          Icons.draw(
            pen,
            Icons.nodes,
            { x: tab.x + 10 * unit, y: middle - 7.5 * unit },
            { color: icon, size: 15 * unit }
          )
          pen.text({ x: tab.x + 32 * unit, y: middle + 4.8 * unit }, shown, type)
        }
      })
      const half = unit / 2
      pen.box(
        { x: box.x + half, y: box.y + half, width: box.width - unit, height: box.height - unit },
        radius * unit - half,
        { fill: "none", stroke: theme.light ? "rgba(0,0,0,0.12)" : "rgba(255,255,255,0.12)", strokeWidth: unit }
      )
    }
  }
  return { framing }
}
