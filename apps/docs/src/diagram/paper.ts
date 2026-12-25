/** How drawings look on the site's paper: its type, its ink, and no color but that of a type. */
import { Record } from "effect"
import { Look } from "effect-diagram"

/** What went wrong, for drawings that mark some of it themselves. */
export const danger = { light: "#b3261e", dark: "#ff9d94" } as const

const light = {
  canvas: "#ecedf0",
  surface: "#fafbfc",
  subtle: "#e2e3e8",
  muted: "#d6d8de",
  grid: "#cdcfd6",
  text: "#1b1b1f",
  text2: "#54565e",
  border: "#7d808a",
  edge: "#54565e",
  strong: "#1b1b1f",
  accent: "#1b1b1f",
  accentTint: "#dcdee4",
  accentLine: "#1b1b1f",
  accentText: "#1b1b1f",
  danger: danger.light
}
const dark = {
  canvas: "#2a2b2f",
  surface: "#35363b",
  subtle: "#3a3b41",
  muted: "#45474e",
  grid: "#484a51",
  text: "#eeeff2",
  text2: "#b0b2ba",
  border: "#878a94",
  edge: "#b0b2ba",
  strong: "#eeeff2",
  accent: "#eeeff2",
  accentTint: "#45474e",
  accentLine: "#eeeff2",
  accentText: "#eeeff2",
  danger: danger.dark
} satisfies Record.ReadonlyRecord<keyof typeof light, string>

export const paper: Look.Look = Look.merge(Look.standard, {
  name: "paper",
  metrics: { font: { family: "Recursive", size: 15 }, stroke: { edge: 1.75, border: 1.5 } },
  light,
  dark
})

/** The same colors for a scene that is put together by hand. */
export const inks = Record.map(light, (color, name) => ({ light: color, dark: dark[name] }))
