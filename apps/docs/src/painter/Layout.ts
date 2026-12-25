/**
 * Everything the shaders need to know about one picture, as numbers. A
 * composition makes it, and it goes to the GPU as one uniform block.
 */
import { Array } from "effect"
import type { Ink } from "./Inks.ts"

export type Vec4 = readonly [x: number, y: number, z: number, w: number]

/** How many mountains a picture can have. */
export const peakCount = 14

/** How many trees stand close by, at the edges of the page. */
export const nearCount = 8

/** How many heaps of cloud. */
export const cloudCount = 6

/** The uniform block's members in their order, with how many `vec4` each has. */
export const fields = [
  ["frame", 1],
  ["camera", 1],
  ["depths", 1],
  ["salt", 1],
  ["light", 1],
  ["sun", 1],
  ["skyTop", 1],
  ["skyHigh", 1],
  ["skyLow", 1],
  ["skyRim", 1],
  ["skyShape", 1],
  ["sunInk", 1],
  ["glowInk", 1],
  ["rays", 1],
  ["orb", 1],
  ["orbLight", 1],
  ["orbShade", 1],
  ["cloudLight", 1],
  ["cloudMid", 1],
  ["cloudShade", 1],
  ["clouds", 1],
  ["heaps", cloudCount],
  ["heavens", 1],
  ["band", 1],
  ["galaxyGlow", 1],
  ["galaxyEdge", 1],
  ["galaxyHeart", 1],
  ["auroraLow", 1],
  ["auroraHigh", 1],
  ["bolt", 1],
  ["lantern", 1],
  ["lanternInk", 1],
  ["beams", 1],
  ["weather", 1],
  ["birds", 1],
  ["haze", 1],
  ["hazeShape", 1],
  ["ground", 1],
  ["shore", 1],
  ["river", 1],
  ["dunes", 1],
  ["carve", 1],
  ["site", 1],
  ["siteShape", 1],
  ["rockLight", 1],
  ["rockMid", 1],
  ["rockShade", 1],
  ["soilLight", 1],
  ["soilMid", 1],
  ["soilShade", 1],
  ["snowLight", 1],
  ["snowShade", 1],
  ["leafLight", 1],
  ["leafMid", 1],
  ["leafShade", 1],
  ["waterLight", 1],
  ["waterDeep", 1],
  ["waves", 1],
  ["trees", 1],
  ["treeline", 1],
  ["treeKind", 1],
  ["nearTrees", nearCount],
  ["growth", 1],
  ["spill", 1],
  ["spillInk", 1],
  ["petal", 1],
  ["peaks", peakCount],
  ["peakShapes", peakCount]
] as const

type Fields = (typeof fields)[number]
export type Block = {
  readonly [Field in Fields as Field[0]]: Field[1] extends 1 ? Vec4 : ReadonlyArray<Vec4>
}

export type FigureKind = "lighthouse" | "sailboat" | "cabin" | "balloon" | "bottle"

/** A figure standing in the land. */
export interface Figure {
  readonly kind: FigureKind
  /** Where its foot is in the world, and how tall it is there. */
  readonly stand: Vec4
  /** What the drawing makes of it: a pattern, a lean, a side. The last says how much its lamps are lit. */
  readonly manner: Vec4
  /** Paint, wall and dark, each in the light and in the shade, and the lamp. */
  readonly inks: ReadonlyArray<Ink>
}

export interface Layout extends Block {
  readonly figures: ReadonlyArray<Figure>
  /** The picture inside the bottle, and which part of the bottle it fills: left, bottom, right and top, in its heights. */
  readonly within?: { readonly layout: Layout; readonly window: Vec4 } | undefined
}

const size = Array.reduce(fields, 0, (sum, [, count]) => sum + count * 4)

const isVec4 = (value: Vec4 | ReadonlyArray<Vec4>): value is Vec4 => value.length === 4 && !Array.isArray(value[0])

/** The bytes of the uniform block. A list that is shorter than its field leaves the rest zero. */
export const pack = (layout: Block): Float32Array<ArrayBuffer> => {
  const packed = new Float32Array(size)
  Array.reduce(fields, 0, (at, [name, count]) => {
    const value = layout[name]
    packed.set(isVec4(value) ? value : Array.flatten(Array.take(value, count)), at)
    return at + count * 4
  })
  return packed
}
