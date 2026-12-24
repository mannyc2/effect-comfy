/**
 * What is behind the window of a drawn workflow (`Frame.window`).
 *
 * `picture` is made of the image that the workflow made, `aurora` of soft lights
 * in a few colors, and `gradient` goes from one color to the next. `dots` and
 * `blueprint` are quiet: a pattern on the color of the theme. `none` leaves the
 * image see-through there.
 *
 * @since 0.0.7
 */
import { Array, Option, Record } from "effect"
import type { Painting, Scenery } from "./internal/backdrop.ts"
import { softening } from "./internal/backdrop.ts"
import type { Pen } from "./internal/pen.ts"
import type { Theme } from "./Theme.ts"

/**
 * What a window stands on.
 *
 * @since 0.0.7
 * @category models
 */
export interface Backdrop {
  /** @internal */
  readonly painting: Painting
}

const slotColors = (theme: Theme, types: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.getSomes(Array.map(types, (type) => Record.get(theme.slots, type)))

const fill = (pen: Pen, { height, width }: Scenery, paint: string): void =>
  pen.box({ x: 0, y: 0, width, height }, 0, { fill: paint })

/**
 * Nothing: the image is see-through around the window.
 *
 * @since 0.0.7
 * @category backdrops
 */
export const none: Backdrop = { painting: () => undefined }

/**
 * One color, or several that go from the top left to the bottom right. Without
 * any, from the color of the theme's MODEL wires to that of its IMAGE wires.
 *
 * @since 0.0.7
 * @category backdrops
 */
export const gradient = (colors?: ReadonlyArray<string>): Backdrop => ({
  painting: (pen, scenery) => {
    const shown = colors ?? slotColors(scenery.theme, ["MODEL", "IMAGE"])
    if (!Array.isReadonlyArrayNonEmpty(shown)) {
      return
    }
    const stops = Array.map(shown, (color, index) => ({ offset: index / Math.max(1, shown.length - 1), color }))
    fill(pen, scenery, pen.paint({ _tag: "LinearGradient", angle: 45, stops }))
  }
})

// Where the lights of an aurora are, in parts of the picture's sides, and how
// far each one reaches.
const lights = [
  { cx: 0.1, cy: 0, r: 0.8 },
  { cx: 1, cy: 0.25, r: 0.7 },
  { cx: 0.75, cy: 1.1, r: 0.7 },
  { cx: 0, cy: 0.95, r: 0.55 }
]

/**
 * Soft lights in the corners, one color each, that fade into one another.
 * Without colors, in those of the theme's MODEL, IMAGE and LATENT wires.
 *
 * @since 0.0.7
 * @category backdrops
 */
export const aurora = (colors?: ReadonlyArray<string>): Backdrop => ({
  painting: (pen, scenery) => {
    const shown = colors ?? slotColors(scenery.theme, ["MODEL", "IMAGE", "LATENT"])
    fill(pen, scenery, scenery.theme.light ? "#f4f1fb" : "#17132b")
    for (const [index, light] of lights.entries()) {
      const color = shown[index % shown.length]
      if (color !== undefined) {
        // Falls off as a bell does, so that no edge shows.
        const stops = Array.map([0, 0.2, 0.4, 0.6, 0.8, 1], (offset) => ({
          offset,
          color,
          opacity: 0.95 * (Math.cos(offset * Math.PI) / 2 + 0.5)
        }))
        fill(pen, scenery, pen.paint({ _tag: "RadialGradient", ...light, stops }))
      }
    }
  }
})

// The color of a quiet backdrop, and of what is drawn on it.
const paper = (theme: Theme): { readonly ground: string; readonly ink: string } =>
  theme.light ? { ground: "#f3f3f1", ink: "#1b1b1f" } : { ground: "#0c0c0f", ink: "#ffffff" }

/**
 * Small dots on black, or on white in a light theme.
 *
 * @since 0.0.7
 * @category backdrops
 */
export const dots: Backdrop = {
  painting: (pen, scenery) => {
    const { theme, unit } = scenery
    const { ground, ink } = paper(theme)
    fill(pen, scenery, ground)
    const [size, radius] = [18 * unit, 1.1 * unit]
    const path = `M${size / 2 - radius} ${size / 2}a${radius} ${radius} 0 1 0 ${2 * radius} 0a${radius} ${radius} 0 1 0 ${-2 * radius} 0Z`
    fill(pen, scenery, pen.paint({ _tag: "Pattern", kind: "custom", size, color: ink, opacity: 0.3, path }))
  }
}

/**
 * Thin lines along the sides of the window and a mark at each of its corners, on
 * black, or on white in a light theme.
 *
 * @since 0.0.7
 * @category backdrops
 */
export const blueprint: Backdrop = {
  painting: (pen, scenery) => {
    const { height, theme, unit, width, window } = scenery
    const { ground, ink } = paper(theme)
    fill(pen, scenery, ground)
    const [left, right] = [window.x, window.x + window.width]
    const [top, bottom] = [window.y, window.y + window.height]
    const line = { stroke: ink, strokeWidth: unit, opacity: 0.14 }
    for (const x of [left, right]) {
      pen.line([{ x, y: 0 }, { x, y: height }], line) // prettier-ignore
    }
    for (const y of [top, bottom]) {
      pen.line([{ x: 0, y }, { x: width, y }], line) // prettier-ignore
    }
    const reach = 9 * unit
    for (const x of [left, right]) {
      for (const y of [top, bottom]) {
        const mark = { stroke: ink, strokeWidth: 1.5 * unit, opacity: 0.7 }
        pen.line([{ x: x - reach, y }, { x: x + reach, y }], mark) // prettier-ignore
        pen.line([{ x, y: y - reach }, { x, y: y + reach }], mark) // prettier-ignore
      }
    }
  }
}

/**
 * The image that the workflow made, large and blurred, so that every drawing has
 * the colors of its own result. That is a picture that the drawing shows
 * (`WorkflowView.withPictures`), of the last node that made one before one that
 * was loaded. A drawing without one stands on `otherwise`, a `gradient` unless
 * given, which is also behind an image that is see-through itself.
 *
 * **Example** (A window on the colors of the image)
 *
 * ```ts import.meta.vitest
 * import { NodeServices } from "@effect/platform-node"
 * import { Array, Effect } from "effect"
 * import { Backdrop, Fonts, Frame, WorkflowImage, WorkflowView } from "effect-comfy/draw"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const image = { mime: "image/png", data: "iVBORw0KGgo=", width: 64, height: 48 }
 * const drawn = Effect.gen(function* () {
 *   const view = yield* WorkflowView.make(yield* EditorWorkflow.decode(Samples.txt2imgEditor), {})
 *   const frame = Frame.window({ backdrop: Backdrop.picture() })
 *   return yield* WorkflowImage.scene(WorkflowView.withPictures(view, { "9": image }), { frame })
 * })
 * const scene = await Effect.runPromise(drawn.pipe(Effect.provide(Fonts.layer), Effect.provide(NodeServices.layer)))
 *
 * Array.filter(scene.marks, ({ _tag }) => _tag === "Image").length // => 2
 * ```
 *
 * @since 0.0.7
 * @category backdrops
 */
export const picture = (otherwise: Backdrop = gradient()): Backdrop => ({
  painting: (pen, scenery) => {
    otherwise.painting(pen, scenery)
    if (Option.isNone(scenery.result)) {
      return
    }
    const { height, width } = scenery
    const shown = scenery.result.value
    const radius = Math.sqrt(width * height) / 18
    const spare = 3 * radius
    // Larger than the picture, since a blur fades at the edges of what it has.
    const scale = Math.max((width + 2 * spare) / shown.width, (height + 2 * spare) / shown.height)
    const [wide, high] = [shown.width * scale, shown.height * scale]
    pen.group({ effect: pen.effect({ _tag: "Blur", radius }, softening) }, () =>
      pen.picture({ x: (width - wide) / 2, y: (height - high) / 2, width: wide, height: high }, shown)
    )
  }
})
