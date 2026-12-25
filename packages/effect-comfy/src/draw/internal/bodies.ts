/**
 * What both looks share: the groups behind the nodes, and the editor's
 * arithmetic on colors. From LiteGraph (ComfyUI_frontend 1.61.13).
 */
import * as Color from "@effect-diagram/scene/Color"
import * as Geometry from "@effect-diagram/scene/Geometry"
import { Option } from "effect"
import type { Box, Group } from "../WorkflowView.ts"
import type { Measure } from "./look.ts"
import type { Pen } from "./pen.ts"

/** A color with `more` added to its lightness, from 0 to 1, as CSS's `hsl()` has it. */
export const lighter = (color: string, more: number): string =>
  Option.match(more === 0 ? Option.none() : Color.rgba(color), {
    onNone: () => color,
    onSome: ([r, g, b]) => {
      const channels = [r / 255, g / 255, b / 255] as const
      const most = Math.max(...channels)
      const least = Math.min(...channels)
      const spread = most - least
      const lightness = (most + least) / 2
      const saturation = spread === 0 ? 0 : spread / (1 - Math.abs(2 * lightness - 1))
      const next = Math.min(1, Math.max(0, lightness + more))
      const reach = saturation * (1 - Math.abs(2 * next - 1))
      // Each channel keeps its place between the least and the most.
      const moved = (value: number) => (next + (spread === 0 ? 0 : ((value - least) / spread - 0.5) * reach)) * 255
      return Color.hex(moved(channels[0]), moved(channels[1]), moved(channels[2]))
    }
  })

/** How bright a color looks, from 0 to 255 (ITU-R BT.601). */
export const brightness = ([r, g, b]: Color.Rgba): number => 0.299 * r + 0.587 * g + 0.114 * b

// A group's title is in the group's color. One too dark to read on the canvas
// is mixed with white until it is this bright.
const titleColor = (color: string): string =>
  Option.match(Color.rgba(color), {
    onNone: () => color,
    onSome: (rgba) => {
      const bright = brightness(rgba)
      return bright < 80 ? Color.over("#ffffff", color, (130 - bright) / (255 - bright)) : color
    }
  })

/** A title as the canvas has it: with a pin after that of a node or a group that is pinned. */
export const titleOn = ({ pinned, title }: Pick<Group, "pinned" | "title">): string =>
  pinned ? `${title}\u{1f4cc}` : title

/** A box that was saved with a side below zero, which the canvas draws to the other side. */
export const upright = ({ height, width, x, y }: Box): Box => ({
  x: Math.min(x, x + width),
  y: Math.min(y, y + height),
  width: Math.abs(width),
  height: Math.abs(height)
})

/** Everything a group paints: its box, its title strip, its resize corner, and its title text. */
export const groupBounds = (group: Group, measure: Measure): Box => {
  const { height, width, x, y } = group.box
  const titleWidth = measure(titleOn(group), { size: 20 })
  return (
    Geometry.union([
      upright({ x, y, width, height }),
      upright({ x, y, width, height: 30 }),
      { x: x + width - 10, y: y + height - 10, width: 10, height: 10 },
      ...(titleWidth > 0 ? [{ x: x + 10, y, width: titleWidth, height: 30 }] : [])
    ]) ?? upright(group.box)
  )
}

/** The color of a group, which its box is tinted with. */
export const groupColor = ({ color }: Pick<Group, "color">): string => Option.getOrElse(color, () => "#333355")

/** A group: a tinted box with a darker strip for its title. */
export const drawGroup = (pen: Pen, group: Group): void => {
  const own = groupColor(group)
  const { height, width, x, y } = group.box
  const strip = upright({ x: x + 0.5, y: y + 0.5, width, height: 30 })
  const all = upright({ x: x + 0.5, y: y + 0.5, width, height })
  pen.group({ opacity: 0.25 }, () => pen.box(strip, 0, { fill: own }))
  pen.group({ opacity: 0.25 }, () => pen.box(all, 0, { fill: own }))
  pen.box(all, 0, { fill: "none", stroke: own, strokeWidth: 1 })
  pen.polygon(
    [
      { x: x + width, y: y + height },
      { x: x + width - 10, y: y + height },
      { x: x + width, y: y + height - 10 }
    ],
    { fill: own }
  )
  pen.text({ x: x + 10, y: y + 22 }, titleOn(group), { size: 20, color: titleColor(own) })
}
