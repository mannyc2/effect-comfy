/** Where what there is to say of a link's other end is written: with the names of the reference, or with what the search finds. */
import { Array, Option, String } from "effect"
import type { AreaId } from "../search/Entry.ts"

const effect = "https://effect.website/docs/v4/api/"

/** A file for each module, and one for all names of Effect. */
export const namesOf = (to: string): Option.Option<string> => {
  if (String.startsWith(to, effect)) {
    return Option.some("effect")
  }
  const [, module] = /^\/reference\/([^/#?]+\/[^/#?]+)(?:#.+)?$/.exec(to) ?? []
  return Option.fromUndefinedOr(module)
}

const areas: ReadonlyArray<{ readonly area: AreaId; readonly has: RegExp }> = [
  { area: "guides", has: /^\/guides\/[^/?]+$/ },
  // Those that someone opened are known in their browser only.
  { area: "workflows", has: /^\/workflows\/(?!yours$)[^/#?]+$/ }
]

/** A guide, a step of one, or a workflow. */
export const areaOf = (to: string): Option.Option<AreaId> =>
  Option.map(
    Array.findFirst(areas, ({ has }) => has.test(to)),
    ({ area }) => area
  )
