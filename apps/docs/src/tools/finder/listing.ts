/** The nodes that go with what someone typed, and with the types that they picked. */
import { Array, String } from "effect"
import { found } from "../../search/rank.ts"
import type { Entry, NodeIndex } from "../nodes/Data.ts"
import { goesWith, type Picked } from "./types.ts"

/** The best match first, or the most used one. */
export const listOf = ({ entries }: NodeIndex, find: string, picked: Picked): ReadonlyArray<Entry> => {
  const fitting = Array.filter(entries, (entry) => goesWith(entry, picked))
  return String.trim(find) === ""
    ? fitting
    : found(find, fitting, ({ category, gives, name, takes, title }) => ({
        title,
        own: String.toLowerCase(name),
        words: Array.join([name, ...takes, ...gives], " "),
        says: category
      }))
}
