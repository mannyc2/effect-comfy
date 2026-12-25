/** Versions of the library in their order. */
import { Array, Number, Order, String } from "effect"

const partsOf = (version: string): ReadonlyArray<number> =>
  Array.getSomes(Array.map(String.split(version, "."), (part) => Number.parse(part)))

/** `0.0.10` is after `0.0.9`. */
export const versionOrder: Order.Order<string> = Order.mapInput(Order.Array(Order.Number), (version: string) =>
  partsOf(version)
)
