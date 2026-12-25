/**
 * `f`, which gives its last result again for the same arguments. A view is
 * drawn more often than what is in it changes.
 */
import { Array } from "effect"
export const lastOf = <A extends ReadonlyArray<unknown>, B>(f: (...args: A) => B): ((...args: A) => B) => {
  let last: { readonly args: A; readonly result: B } | undefined
  return (...args) => {
    if (
      last === undefined ||
      last.args.length !== args.length ||
      Array.some(args, (each, index) => each !== last?.args[index])
    ) {
      last = { args, result: f(...args) }
    }
    return last.result
  }
}
