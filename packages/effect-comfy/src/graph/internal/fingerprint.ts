/**
 * A short hash of text that stays the same from one version of Effect to the
 * next, for what is written down and compared later: the hashes a generated
 * node module records, and the ids `Graph.build` gives nodes by content.
 */
import { Array, String } from "effect"

// Effect's `Hash.string` as of 4.1 (djb2 over UTF-16 units, last to first,
// then `Hash.optimize`), kept here because what it hashes is recorded: a
// change in Effect's in-memory hash must not mark every generated file out of
// date, or give every node a new id.
const fingerprint = (text: string): number => {
  const hash = Array.reduceRight(
    Array.getSomes(Array.makeBy(text.length, (i) => String.charCodeAt(text, i))),
    5381,
    (h, unit) => Math.imul(h, 33) ^ unit
  )
  return (hash & 0xbfffffff) | ((hash >>> 1) & 0x40000000)
}

/** The hash of `text` as eight hexadecimal digits. */
export const hashOf = (text: string): string => String.padStart((fingerprint(text) >>> 0).toString(16), 8, "0")
