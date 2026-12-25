/** The headings that a page's exports are under, and their order. */
import { Array, Option, Order, String } from "effect"
import type { Entry } from "./exports.ts"
import { subjectOf, subjects } from "./subjects.ts"

const first = ["Services", "Layers", "Constructors", ...Array.map(subjects, ({ name }) => name)]
const last = ["Groups", "Middleware", "Models", "Errors", "Constants", "References", "Type ids"]

const byCategory: ReadonlyMap<string, string> = new Map([
  ["utils", "Other functions"],
  ["identifiers", "Ids"],
  ["type ids", "Type ids"],
  ["getters", "Reading"],
  ["accessors", "Reading"]
])

export const headingOf = ({ category, kind, name }: Entry): string => {
  switch (kind) {
    case "service":
      return "Services"
    case "layer":
      return "Layers"
    case "error":
      return "Errors"
    case "group":
      return "Groups"
    case "middleware":
      return "Middleware"
    case "reference":
      return "References"
    case "procedure":
      return Option.getOrElse(subjectOf(name), () => "Procedures")
    default:
      return byCategory.get(category) ?? String.capitalize(category)
  }
}

const placeIn = (names: ReadonlyArray<string>, name: string): Option.Option<number> =>
  Array.findFirstIndex(names, (each) => each === name)

/** The headings of a page in their order. One that isn't known keeps its place in the source, in the middle. */
export const ordered = (module: string, headings: ReadonlyArray<string>): ReadonlyArray<string> => {
  const names = Array.dedupe(headings)
  const place = (name: string) =>
    Option.firstSomeOf([
      // `ComfyError` is there for them.
      name === "Errors" && String.endsWith(module, "Error") ? Option.some(-1) : Option.none(),
      placeIn(first, name),
      Option.map(placeIn(last, name), (index) => 1000 + index),
      Option.map(placeIn(names, name), (index) => 100 + index)
    ]).pipe(Option.getOrElse(() => 0))
  return Array.sortWith(names, (name) => place(name), Order.Number)
}
