/**
 * What something is made from, in an order it can be made in.
 */
import { Array } from "effect"

/**
 * Everything `start` reads from, through any number of steps, but for what is
 * `done`, each after what it reads from itself. It keeps its own list of what
 * is left, as a workflow in a long chain is deeper than the call stack.
 */
export const dependencyOrder = <A>(
  start: A,
  sourcesOf: (each: A) => ReadonlyArray<A>,
  done: (each: A) => boolean
): Iterable<A> => {
  const ordered = new Set<A>()
  const left = Array.reverse(sourcesOf(start))
  for (let next = left.at(-1); next !== undefined; next = left.at(-1)) {
    const missing = Array.filter(sourcesOf(next), (source) => !done(source) && !ordered.has(source))
    if (Array.isReadonlyArrayNonEmpty(missing)) {
      left.push(...Array.reverse(missing))
    } else {
      left.pop()
      if (!done(next)) {
        ordered.add(next)
      }
    }
  }
  return ordered
}
