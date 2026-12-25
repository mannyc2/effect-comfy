/**
 * What everything in a landscape follows: what was asked for, which place and
 * hour that makes it, how the page is divided, and the inks.
 */
import { Array, Option } from "effect"
import { type Dice, dice } from "./Dice.ts"
import { type Color, type Ink, mix, type Mood, moods, steer } from "./Inks.ts"
import type { Vec4 } from "./Layout.ts"
import type { Scene, Word } from "./Words.ts"

/** The camera: how long its lens is, how high it stands, and how near and far it sees. */
export const focal = 1.5
export const eye = 1
export const near = 1.5
export const far = 140

/** A length across the page, as long as it is in the world at a depth. */
export const at = (length: number, depth: number): number => (length * depth) / focal

export const clamp = (x: number, low: number, high: number): number => Math.min(high, Math.max(low, x))
export const vec = (ink: Ink, w = 0): Vec4 => [ink[0], ink[1], ink[2], w]

/** As many as `count`, which can be none: `Array.makeBy` makes at least one. */
export const several = <A>(count: number, make: (i: number) => A): ReadonlyArray<A> =>
  count > 0 ? Array.makeBy(count, make) : []

export interface Page {
  readonly width: number
  readonly height: number
}

/** Whether a landscape is the whole picture, the world in a bottle, or what is around one. */
export type Setting = "open" | "within" | "around"

const lands = ["desert", "snow", "forest", "meadow"] as const
const waters = ["island", "beach", "river", "lake", "sea"] as const
const hours = ["dawn", "day", "sunset", "dusk", "night"] as const

export type Land = (typeof lands)[number] | "valley"
export type Water = (typeof waters)[number] | "none"
export type Hour = (typeof hours)[number]

/** The figures that can be a picture's subject. The first one a prompt names is. */
const heroes = ["lighthouse", "sailboat", "cabin", "balloon"] as const
export type Hero = (typeof heroes)[number]

export interface Plan {
  /** Chance, which the seed decides, and a little of it that follows the prompt's text. */
  readonly d: Dice
  readonly small: Dice
  readonly has: (word: Word) => boolean
  readonly bars: (word: Word) => boolean
  readonly colorOf: (word: Word) => Color | undefined
  readonly isMany: (word: Word) => boolean
  readonly setting: Setting
  readonly land: Land
  readonly water: Water
  readonly hour: Hour
  readonly dark: boolean
  readonly storm: boolean
  /** Whether clouds cover the whole sky. */
  readonly overcast: boolean
  readonly mood: Mood
  /** An ink turned toward the colors that the prompt gives the whole picture. */
  readonly tint: (ink: Ink, share: number) => Ink
  readonly hero: Hero | undefined
  /** The page: how wide and tall it is, where the horizon lies and how much sky is over it. */
  readonly across: number
  readonly top: number
  readonly horizon: number
  readonly room: number
  /** The subject stands on one side, 1 for the right, and the light on the other. */
  readonly side: 1 | -1
  readonly subjectX: number
  readonly sunX: number
}

type Asked = Pick<Plan, "d" | "has">

const waterOf = ({ d, has }: Asked, land: Land | undefined): Water => {
  const asked = Array.findFirst(waters, (water) => has(water))
  if (Option.isSome(asked)) return asked.value
  if (has("lighthouse")) return "sea"
  if (has("sailboat")) return land || d.chance("a boat on a lake", 0.3) ? "lake" : "sea"
  if (land || has("cactus") || has("flowers")) return "none"
  if (has("palms")) return d.pick("water by the palms", ["beach", "island"])
  if (has("balloon")) return d.pick("water under the balloon", ["none", "lake", "none", "river"])
  return d.pick("water", ["lake", "none", "river", "lake", "none"])
}

const landOf = ({ d, has }: Asked, water: Water): Land => {
  if (has("cactus")) return "desert"
  if (has("flowers")) return "meadow"
  if (water === "sea" || water === "beach" || water === "island") return "valley"
  if (has("balloon") && water === "none") return d.pick("land under the balloon", ["meadow", "desert", "valley"])
  return d.pick("land", ["valley", "forest", "meadow", "valley"])
}

/** The hours at which a color is in the sky by itself. */
const hoursOf: { readonly [Name in Color]?: Array.NonEmptyReadonlyArray<Hour> } = {
  red: ["sunset", "dusk"],
  orange: ["sunset", "dawn"],
  gold: ["sunset", "dawn"],
  green: ["day", "dawn"],
  teal: ["day", "dawn", "night"],
  blue: ["day", "night", "dusk"],
  purple: ["dusk", "sunset", "night"],
  pink: ["dawn", "sunset", "dusk"],
  black: ["night"]
}

const hourOf = ({ d, has }: Asked, setting: Setting, [color]: ReadonlyArray<Color>): Hour => {
  const asked = Array.findFirst(hours, (hour) => has(hour))
  if (Option.isSome(asked)) return asked.value
  if (has("rainbow")) return "day"
  if (has("sun")) return d.pick("hour of the sun", ["day", "sunset", "dawn"])
  if (has("aurora") || has("galaxy") || has("stars")) return "night"
  if (has("moon") || has("crescent") || has("planet")) return d.pick("hour of the moon", ["night", "dusk", "night"])
  // What is in the bottle glows, which wants a darker hour around it.
  if (setting === "around") return d.pick("hour around the glow", ["dusk", "night", "dusk", "sunset", "dawn", "night"])
  if (setting === "within") return d.pick("hour in the bottle", ["day", "sunset", "dawn", "day", "sunset"])
  const fitting = color && hoursOf[color]
  if (fitting) return d.pick("hour of the color", fitting)
  return d.pick("hour", ["sunset", "dawn", "day", "dusk", "sunset", "day", "night"])
}

/** Where the horizon lies, from the page's foot, on a square page. */
const horizons = { sea: 0.35, island: 0.36, beach: 0.42, lake: 0.42, river: 0.42, none: 0.37 }

/** `faith` is how closely the picture keeps to the prompt, up to 1. */
export const planOf = (scene: Scene, seed: number, page: Page, setting: Setting, faith: number): Plan => {
  const d = dice(seed)
  const said = (word: Word) => Array.findFirst(scene.words, (each) => each.word === word)
  const has = (word: Word) => Option.isSome(said(word))
  const asked = { d, has }

  const land = Option.getOrUndefined(Array.findFirst(lands, (each) => has(each)))
  const water = waterOf(asked, land)
  const hour = hourOf(asked, setting, scene.colors)
  const storm = has("storm") || has("lightning")
  const overcast = storm || has("rain")

  const tint = (ink: Ink, share: number) =>
    Array.reduce(scene.colors, ink, (mixed, color) =>
      steer(mixed, color, (share * (0.4 + 0.6 * faith)) / scene.colors.length)
    )
  const low = has(hour) && hour !== "day" ? hour : storm ? "storm" : "rain"
  const base: Mood = d.pick("mood", moods[overcast ? (hour === "night" ? "stormNight" : low) : hour])
  // Fog hides the sky too, the more the lower.
  const skyInk = (ink: Ink, fog: number, share: number) => tint(has("fog") ? mix(ink, base.haze, fog) : ink, share)

  const short = Math.min(page.width, page.height)
  const across = page.width / short
  const top = page.height / short
  const side = d.chance("side", 0.5) ? 1 : -1
  const usual = horizons[water] + d.between("horizon", -0.045, 0.045) - 0.06 * (top - 1) - (has("balloon") ? 0.06 : 0)
  const horizon = top * (setting === "within" ? d.between("low horizon", 0.24, 0.3) : clamp(usual, 0.22, 0.52))
  return {
    d,
    small: dice(scene.text).of("small"),
    has,
    bars: (word) => Array.contains(scene.without, word),
    colorOf: (word) => Option.getOrUndefined(said(word))?.color,
    isMany: (word) => Option.getOrUndefined(said(word))?.many === true,
    setting,
    land: land ?? landOf(asked, water),
    water,
    hour,
    dark: hour === "night" || hour === "dusk",
    storm,
    overcast,
    mood: {
      sky: [
        skyInk(base.sky[0], 0.4, 0.75),
        skyInk(base.sky[1], 0.55, 0.7),
        skyInk(base.sky[2], 0.75, 0.55),
        skyInk(base.sky[3], 0.6, 0.3)
      ],
      sun: tint(base.sun, 0.12),
      haze: tint(base.haze, 0.6),
      key: tint(base.key, 0.25),
      shade: tint(base.shade, 0.75)
    },
    tint,
    hero: Option.getOrUndefined(Array.findFirst(heroes, (each) => has(each))),
    across,
    top,
    horizon,
    room: top - horizon,
    side,
    subjectX: side * across * d.between("subject", 0.14, 0.21),
    sunX: -side * across * d.between("sun x", 0.12, 0.27)
  }
}
