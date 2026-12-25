/**
 * Going over the lists of a file, which can be of any length: a node has a
 * hundred inputs at most, but a damaged or hostile file can give it thousands.
 */
import { Array, Option } from "effect"

/** The largest that anything in a list has, or `least`. A call of `Math.max` has no room for a list of any length. */
export const largest = <A>(all: ReadonlyArray<A>, least: number, of: (each: A) => number): number =>
  Array.reduce(all, least, (most, each) => Math.max(most, of(each)))

/** What is at a place in a list, and nothing past its ends. A layout asks this too often to make an `Option` each time. */
export const at = <A>(all: ReadonlyArray<A>, index: number): A | undefined => (index < 0 ? undefined : all.at(index))

/** Finds what goes with a key, by the first pair that has it, without going over the list each time. */
export const lookup = <K, V>(pairs: ReadonlyArray<readonly [key: K, value: V]>): ((key: K) => Option.Option<V>) => {
  // The last pair of a key is the one that a `Map` keeps.
  const first = new Map(Array.reverse(pairs))
  return (key) => Option.fromUndefinedOr(first.get(key))
}
