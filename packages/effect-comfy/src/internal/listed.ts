/** Lists written out in a sentence. */
import { Array } from "effect"

/** `a`, `a or b`, `a, b or c`; empty for none. */
export const listed = (items: ReadonlyArray<string>, last: "and" | "or"): string =>
  Array.match(items, {
    onEmpty: () => "",
    onNonEmpty: (all) =>
      Array.match(Array.initNonEmpty(all), {
        onEmpty: () => Array.lastNonEmpty(all),
        onNonEmpty: (others) => `${Array.join(others, ", ")} ${last} ${Array.lastNonEmpty(all)}`
      })
  })
