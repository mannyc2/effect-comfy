/**
 * An object with something for each output of a node class.
 */
import { Array, Option, Record } from "effect"

/**
 * An object with `valueAt` of each output, by the output's name and by its
 * position, which can be destructured as a list. It is not an array: three of
 * ComfyUI's classes have an output called `length`. The positions are hidden,
 * so that the keys are the outputs' names, and an output whose name is a
 * number keeps it.
 */
export const byNameAndPosition = <A>(
  outputs: ReadonlyArray<readonly [name: string, type: string]>,
  valueAt: (slot: number) => A
): Record<string, A> => {
  const values = Array.map(outputs, (_, slot) => valueAt(slot))
  const named = Record.fromEntries(Array.zipWith(outputs, values, ([name], value) => [name, value]))
  if (!Array.isReadonlyArrayNonEmpty(values)) {
    return named
  }
  const inOrder = Array.map(values, (value, slot) => Option.getOrElse(Record.get(named, `${slot}`), () => value))
  const all = { ...named }
  Object.defineProperties(all, {
    ...Record.fromEntries(Array.map(inOrder, (value, slot) => [`${slot}`, { value }])),
    [Symbol.iterator]: { value: () => inOrder[Symbol.iterator]() }
  })
  return all
}
