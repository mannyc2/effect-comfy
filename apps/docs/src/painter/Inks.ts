/**
 * Color, as a printer has it: a few inks that belong together. Each hour has a
 * handful of moods, picked by hand: what the sky goes through, what the light
 * makes of a white wall, and what is left in the shade. The ink of anything
 * else is its own color in that light and in that shade.
 */
import { type Array, type Record, String } from "effect"

/** Red, green and blue from 0 to 1, as a screen has them. */
export type Ink = readonly [red: number, green: number, blue: number]

/** Lightness, and how far to green or red and to blue or yellow (OKLab), in which a mix of two inks looks like one. */
type Lab = readonly [light: number, a: number, b: number]

export const hex = (code: string): Ink => {
  const all = Number.parseInt(String.slice(code, 1), 16)
  return [(all >> 16) / 255, ((all >> 8) & 255) / 255, (all & 255) / 255]
}

const toLinear = (x: number) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
const fromLinear = (x: number) => {
  const y = Math.min(1, Math.max(0, x))
  return y <= 0.0031308 ? y * 12.92 : 1.055 * y ** (1 / 2.4) - 0.055
}

const toLab = ([red, green, blue]: Ink): Lab => {
  const [r, g, b] = [toLinear(red), toLinear(green), toLinear(blue)]
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  ]
}

const fromLab = ([light, a, b]: Lab): Ink => {
  const l = (light + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (light - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (light - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  ]
}

export const mix = (from: Ink, to: Ink, share: number): Ink => {
  const [a, b] = [toLab(from), toLab(to)]
  return fromLab([a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share, a[2] + (b[2] - a[2]) * share])
}

/** The ink with its lightness and its strength of color multiplied. */
export const adjust = (ink: Ink, light: number, strength: number): Ink => {
  const [l, a, b] = toLab(ink)
  return fromLab([l * light, a * strength, b * strength])
}

/** What a thing of one color looks like in light of another. `share` of it is the light itself, which ties a picture together. */
export const under = (ink: Ink, light: Ink, strength: number, share: number): Ink =>
  mix(
    [
      fromLinear(toLinear(ink[0]) * toLinear(light[0]) * strength),
      fromLinear(toLinear(ink[1]) * toLinear(light[1]) * strength),
      fromLinear(toLinear(ink[2]) * toLinear(light[2]) * strength)
    ],
    light,
    share
  )

/** The inks of an hour. The sky's four go from its top down to the horizon. */
export interface Mood {
  readonly sky: readonly [top: Ink, high: Ink, low: Ink, rim: Ink]
  readonly sun: Ink
  readonly haze: Ink
  /** What a white wall is in the light, and in the shade. */
  readonly key: Ink
  readonly shade: Ink
}

const mood = (
  top: string,
  high: string,
  low: string,
  rim: string,
  rest: readonly [sun: string, haze: string, key: string, shade: string]
): Mood => ({
  sky: [hex(top), hex(high), hex(low), hex(rim)],
  sun: hex(rest[0]),
  haze: hex(rest[1]),
  key: hex(rest[2]),
  shade: hex(rest[3])
})

export const moods = {
  dawn: [
    mood("#5d7fb3", "#a9b6d8", "#f3c6bd", "#ffe6c4", ["#fff6dc", "#e9c9c6", "#ffd9b0", "#5b5f92"]),
    mood("#4a5f9e", "#c08fb6", "#f7a99a", "#ffe0b0", ["#fff1cf", "#eeb5ab", "#ffc9a0", "#54477f"]),
    mood("#2f7c93", "#8cc0b8", "#f2e0b4", "#fff0cf", ["#fffbe4", "#cfe0c8", "#ffe6b0", "#3b6a7d"])
  ],
  day: [
    mood("#1d5f97", "#4a9fc4", "#a9d8d3", "#f6ecce", ["#fffbe6", "#bfdcd2", "#fff0cf", "#3f6b8c"]),
    mood("#0f6f7c", "#3fa79f", "#b9dcc0", "#f8efcf", ["#fffbe0", "#c3dfc9", "#fff3cc", "#2f6670"]),
    mood("#1b3f8f", "#4b86c9", "#a8d0e6", "#fbe9d0", ["#fffaf0", "#bcd3e3", "#fff1dc", "#41598f"])
  ],
  sunset: [
    mood("#2b2a5c", "#8a3f7d", "#ef7a5a", "#ffd08a", ["#fff0c4", "#f09a72", "#ffb070", "#5a2a6a"]),
    mood("#3a1f4d", "#b13a4e", "#f2703a", "#ffc55a", ["#fff3b8", "#ee8a4c", "#ffb258", "#6a2448"]),
    mood("#12455a", "#3f8a8c", "#f1a766", "#ffdf9c", ["#fff6cf", "#e7ae7c", "#ffbf78", "#2b4a63"]),
    mood("#2e3f86", "#9c6bb5", "#ff9a8b", "#ffd9a8", ["#fff4d8", "#f3a99a", "#ffb48f", "#4e3f8a"])
  ],
  dusk: [
    mood("#141a3c", "#34407f", "#a06a9f", "#f6b79a", ["#fff0d8", "#a87a9e", "#e79b9a", "#2a2a5c"]),
    mood("#0d1f3f", "#22527f", "#6aa0b5", "#f3c9a3", ["#fff3dc", "#7fa3b0", "#d9b3a0", "#1c3a5e"]),
    mood("#1f1233", "#5a2a5e", "#b5506a", "#f59a6c", ["#ffe9c8", "#a9566c", "#f08f78", "#3a1a48"])
  ],
  night: [
    mood("#070b20", "#10214a", "#245078", "#5f98a0", ["#f6f2dc", "#2f5f7c", "#7fb0c8", "#10204a"]),
    mood("#0d0825", "#241650", "#4a3a8a", "#8a76b8", ["#f8efe2", "#4c4488", "#a79ad8", "#1a1245"]),
    mood("#04131c", "#0a2f38", "#14606a", "#5aa892", ["#f4f4d8", "#1f6a6e", "#86c9b5", "#08303a"])
  ],
  storm: [
    mood("#222c38", "#3d4e5c", "#74878a", "#c9c6a4", ["#f4efd0", "#80908e", "#c5c8a8", "#2a3a48"]),
    mood("#1a2a2a", "#365350", "#7a9482", "#d7cf9a", ["#f7f0c4", "#879c86", "#d0cc9c", "#24403f"]),
    mood("#231f33", "#4a4260", "#8f7484", "#e8b48a", ["#ffe9c4", "#927c88", "#deb596", "#33294a"])
  ],
  rain: [
    mood("#46607a", "#7393a6", "#abc0c4", "#e6e6d2", ["#f6f2de", "#a6babf", "#dde2d6", "#3f5870"]),
    mood("#48496b", "#7f7b9e", "#bda9b8", "#f0d3b6", ["#fff0d8", "#b2a3b3", "#ecd2c0", "#484770"]),
    mood("#2f5a5e", "#5f8f8a", "#a5c0ac", "#e9e6c4", ["#f7f4da", "#a2bcaa", "#dbe2c6", "#32585c"])
  ],
  stormNight: [
    mood("#090d18", "#172234", "#34465a", "#6a7d84", ["#e9eee0", "#3a4b5c", "#8fa5ae", "#121c30"]),
    mood("#0a1114", "#16292d", "#33524f", "#728c78", ["#eef0d6", "#3a5654", "#93ab98", "#10262a"])
  ]
} satisfies Record.ReadonlyRecord<string, Array.NonEmptyReadonlyArray<Mood>>

/** The colors a prompt can name, as hue in degrees and strength (OKLCH), or as lightness for those without a hue. */
export const colors = {
  red: { ink: hex("#d8322a"), hue: 27, strength: 1.15 },
  orange: { ink: hex("#ee7a24"), hue: 52, strength: 1.1 },
  gold: { ink: hex("#eab02c"), hue: 85, strength: 1 },
  green: { ink: hex("#3f9a56"), hue: 150, strength: 1 },
  teal: { ink: hex("#1f9a98"), hue: 195, strength: 1 },
  blue: { ink: hex("#2f6fd0"), hue: 258, strength: 1.05 },
  purple: { ink: hex("#7b47c8"), hue: 300, strength: 1.15 },
  pink: { ink: hex("#f07aa8"), hue: 355, strength: 1.1 },
  brown: { ink: hex("#8a5a38"), hue: 58, strength: 0.6 },
  white: { ink: hex("#f4efe4"), hue: undefined, strength: 0.45 },
  gray: { ink: hex("#8d9096"), hue: undefined, strength: 0.15 },
  black: { ink: hex("#23222a"), hue: undefined, strength: 0.3 }
} as const satisfies Record.ReadonlyRecord<
  string,
  { readonly ink: Ink; readonly hue: number | undefined; readonly strength: number }
>

export type Color = keyof typeof colors

/** Turns an ink toward a color by a share. What is nearly gray takes some of its color on. */
export const steer = (ink: Ink, color: Color, share: number): Ink => {
  const { hue, strength } = colors[color]
  const [light, a, b] = toLab(ink)
  const chroma = Math.hypot(a, b)
  if (hue === undefined) return fromLab([light, a * (1 - share * (1 - strength)), b * (1 - share * (1 - strength))])
  // A dark yellow is olive, where one expects bronze.
  const warm = hue > 60 && hue < 115 ? (1 - light) * 45 : 0
  const to = ((hue - warm) * Math.PI) / 180
  const strong = Math.max(chroma, 0.07 + 0.05 * light) * strength
  // Straight across the color circle, not around it: blue on its way to gold must not be green.
  const x = a + (strong * Math.cos(to) - a) * share
  const y = b + (strong * Math.sin(to) - b) * share
  const lost = (chroma + (strong - chroma) * share) / Math.max(Math.hypot(x, y), 1e-4)
  const back = Math.min(lost, 1.6)
  return fromLab([light, x * back, y * back])
}
