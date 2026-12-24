/**
 * Text as the drawings set it: cut where it needs another typeface, and
 * measured.
 */
import * as Text from "@effect-diagram/text/Text"
import { Effect, String } from "effect"
import * as Fonts from "../Fonts.ts"
import * as Coverage from "./coverage.ts"

/**
 * The characters that fonts for Chinese, Japanese and Korean make about as wide
 * as they are tall, as the inside of a regular expression's character class.
 */
export const wideRange =
  "\\u{1100}-\\u{115f}\\u{2e80}-\\u{a4cf}\\u{ac00}-\\u{d7a3}\\u{f900}-\\u{faff}\\u{fe30}-\\u{fe6f}\\u{ff01}-\\u{ff60}\\u{ffe0}-\\u{ffe6}\\u{20000}-\\u{3ffff}"

// Those of them that are Korean.
const koreanRange = "\\u{1100}-\\u{115f}\\u{3131}-\\u{318e}\\u{a960}-\\u{a97c}\\u{ac00}-\\u{d7a3}"

// An emoji by default, or a symbol that the variation selector after it makes
// one; a stretch of wide characters; and symbols that a typeface lacks.
const elsewhere = (lacks: string): RegExp =>
  new RegExp(
    `(?<emoji>(?:[\\p{Emoji_Presentation}\\u{1f000}-\\u{1faff}]\\u{fe0f}?|\\p{Emoji}\\u{fe0f})+)|` +
      `(?<korean>[${koreanRange}]+)|(?<wide>(?:(?![${koreanRange}])[${wideRange}])+)|(?<symbols>[${lacks}]+)`,
    "gu"
  )

const notInSans = elsewhere(Coverage.onlyMono)
const notInMono = elsewhere(Coverage.onlySans)

// Noto Emoji has the information sign in a square, not in a circle.
const circledSign = "\u{1f6c8}"
const squaredSign = "\u{2139}"

// What shapes the characters beside it and shows nothing itself.
const unseen = /\p{Default_Ignorable_Code_Point}|\u{20e3}/gu

/** A stretch of text in one family. */
export interface Stretch {
  readonly text: string
  readonly family: string
}

/**
 * Cuts text where it needs another typeface than `family`: for its emoji, its
 * Chinese and Japanese characters, its Korean ones, and the symbols that
 * `family` lacks.
 */
export const stretches = (text: string, family: string): ReadonlyArray<Stretch> => {
  const cut: Array<Stretch> = []
  const add = (part: string, face: string) => {
    const shown = String.replace(part, unseen, "")
    if (shown !== "") {
      cut.push({ text: shown, family: face })
    }
  }
  const [pattern, second] = family === Fonts.mono ? [notInMono, Fonts.sans] : [notInSans, Fonts.mono]
  let from = 0
  for (const match of String.matchAll(text, pattern)) {
    const [part] = match
    const at = match.index ?? 0
    add(String.slice(text, from, at), family)
    const is = (name: string): boolean => match.groups?.[name] !== undefined
    if (is("emoji")) {
      add(String.replaceAll(part, circledSign, squaredSign), Fonts.emoji)
    } else {
      add(part, is("korean") ? Fonts.korean : is("wide") ? Fonts.wide : second)
    }
    from = at + part.length
  }
  add(String.slice(text, from), family)
  return cut
}

/**
 * Measures text set in these typefaces, as the drawings need it: plainly,
 * without an Effect for each string.
 */
export const measure: Effect.Effect<Text.Measure, Text.FontError, Text.Fonts> = Effect.gen(function* () {
  const fonts = yield* Text.Fonts
  const tables = yield* Effect.forEach([Fonts.sans, Fonts.mono, Fonts.emoji, Fonts.wide, Fonts.korean], (family) =>
    Effect.map(fonts.table({ family, size: 1 }), (table) => [family, table] as const)
  )
  const italics = yield* fonts.table({ family: Fonts.sans, size: 1, style: "italic" })
  // `fromTables` tells typefaces apart by their family alone.
  const inUpright = Text.fromTables(new Map(tables))
  const inItalic = Text.fromTables(new Map([...tables, [Fonts.sans, italics]]))
  return (run) => (run.font.style === "italic" ? inItalic(run) : inUpright(run))
})
