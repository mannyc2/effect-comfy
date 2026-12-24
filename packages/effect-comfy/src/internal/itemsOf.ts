/**
 * What can be read of a list that a file keeps, nothing when it is not one. Each
 * item is read on its own, so that one that is damaged does not take the others
 * with it.
 */
import { Array, Option, Schema } from "effect"

const decodeList = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown))

export const itemsOf = <A>(list: unknown, read: (item: unknown, index: number) => Option.Option<A>): ReadonlyArray<A> =>
  Array.getSomes(
    Array.map(
      Option.getOrElse(decodeList(list), () => []),
      (item, index) => read(item, index)
    )
  )
