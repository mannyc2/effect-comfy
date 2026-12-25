/** What the site's stylesheets declare, read from the stylesheets themselves. */
import { Array, Option, pipe, Record, String } from "effect"
import base from "../ui/base.css?raw"
import tokens from "../ui/tokens.css?raw"

type Declared = Readonly<Record<string, string>>

interface Rule {
  readonly selectors: ReadonlyArray<string>
  readonly declared: Declared
}

/** The rules that count without a condition. */
export const rulesOf = (css: string): ReadonlyArray<Rule> =>
  pipe(
    css,
    String.replaceAll(/\/\*[\s\S]*?\*\//g, ""),
    String.replaceAll(/@(?:media|supports|font-face|property|keyframes)[^{]*\{(?:[^{}]|\{[^{}]*\})*\}/g, ""),
    String.matchAll(/([^{}]+)\{([^{}]*)\}/g),
    Array.fromIterable,
    Array.map(([, selectors = "", body = ""]) => ({
      selectors: Array.map(String.split(selectors, ","), (each) => String.trim(each)),
      declared: Record.fromEntries(
        Array.map(Array.fromIterable(String.matchAll(body, /([\w-]+):([^;]+);/g)), ([, name = "", value = ""]) => [
          name,
          pipe(value, String.replaceAll(/\s+/g, " "), String.trim)
        ])
      )
    }))
  )

const rules = rulesOf(`${tokens}\n${base}`)

/** What a declaration says, and nothing where there is none. */
export const textOf = (declared: Declared, name: string): string =>
  Option.getOrElse(Record.get(declared, name), () => "")

/** All that is declared for a selector, the last of each name. */
export const declaredFor = (selector: string): Declared =>
  Array.reduce(
    Array.filter(rules, ({ selectors }) => Array.contains(selectors, selector)),
    Record.empty<string, string>(),
    (all, { declared }) => ({ ...all, ...declared })
  )

/** Where a color is: on paper while the page is light or dark, or on the canvas, which always is dark. */
export type Ground = "light" | "dark" | "canvas"

const paper = declaredFor(":root")
const declaredOn: Readonly<Record<Ground, Declared>> = {
  light: paper,
  dark: paper,
  canvas: { ...paper, ...declaredFor(".canvas-scope") }
}

/** Red, green and blue from 0 to 255, and how much of what is under it a color hides. */
export interface Color {
  readonly red: number
  readonly green: number
  readonly blue: number
  readonly alpha: number
}

const clear: Color = { red: 0, green: 0, blue: 0, alpha: 0 }

/** A share of one color and the rest of another, as the browser mixes them. */
const mixed = (one: Color, two: Color, share: number): Color => {
  const alpha = one.alpha * share + two.alpha * (1 - share)
  const part = (from: number, to: number) =>
    alpha === 0 ? 0 : (from * one.alpha * share + to * two.alpha * (1 - share)) / alpha
  return {
    red: part(one.red, two.red),
    green: part(one.green, two.green),
    blue: part(one.blue, two.blue),
    alpha
  }
}

const inside = (value: string, name: string): Option.Option<ReadonlyArray<string>> =>
  String.startsWith(value, `${name}(`)
    ? Option.some(
        // The commas that aren't in brackets of their own.
        Array.map(
          Array.fromIterable(
            String.matchAll(String.slice(value, name.length + 1, -1), /(?:[^,()]|\((?:[^()]|\([^()]*\))*\))+/g)
          ),
          ([part]) => String.trim(part)
        )
      )
    : Option.none()

const valued = (value: string, ground: Ground): Option.Option<Color> => {
  if (value === "transparent") {
    return Option.some(clear)
  }
  if (/^#[0-9a-f]{6}$/i.test(value)) {
    const at = (from: number) => Number.parseInt(String.slice(value, from, from + 2), 16)
    return Option.some({ red: at(1), green: at(3), blue: at(5), alpha: 1 })
  }
  return pipe(
    Option.flatMap(inside(value, "var"), ([name = ""]) =>
      Option.flatMap(Record.get(declaredOn[ground], name), (next) => valued(next, ground))
    ),
    Option.orElse(() =>
      Option.flatMap(inside(value, "light-dark"), ([light = "", dark = ""]) =>
        valued(ground === "light" ? light : dark, ground)
      )
    ),
    Option.orElse(() =>
      Option.flatMap(inside(value, "color-mix"), ([, one = "", two = ""]) => {
        const [, color = "", share = ""] = /^(.*) ([\d.]+)%$/.exec(one) ?? []
        return Option.map(Option.all([valued(color, ground), valued(two, ground)]), ([first, second]) =>
          mixed(first, second, Number.parseFloat(share) / 100)
        )
      })
    )
  )
}

/** The color of a token, such as `--ink`. */
export const colorOf = (token: string, ground: Ground): Option.Option<Color> => valued(`var(${token})`, ground)

export const hexOf = ({ blue, green, red }: Color): string =>
  `#${Array.join(
    Array.map([red, green, blue], (part) => String.padStart(Math.round(part).toString(16), 2, "0")),
    ""
  )}`

const light = ({ blue, green, red }: Color): number => {
  const [r = 0, g = 0, b = 0] = Array.map([red, green, blue], (part) => {
    const share = part / 255
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** How well one color is told from another, from 1 to 21. Text needs 4.5, and an edge that says something 3. */
export const contrast = (one: Color, two: Color): number => {
  const [a, b] = [light(one), light(two)]
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

/** What words are written in, and what they are written on. A solid button turns the two around. */
export const inks = ["--ink", "--soft", "--wrong", "--good"] as const
export const papers = ["--paper", "--raised", "--ground", "--groove"] as const

/** The types that have a color of their own, in the order of the stylesheet. */
export const wires: ReadonlyArray<readonly [type: string, color: string]> = Array.flatMap(
  rules,
  ({ declared, selectors }) =>
    Array.flatMap(selectors, (selector) => {
      const [, type] = /^\[data-wire="(\w+)"\]$/.exec(selector) ?? []
      const color = declared["--wire"]
      return type === undefined || color === undefined ? [] : [[type, color] as const]
    })
)
