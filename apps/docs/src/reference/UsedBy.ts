/** What else in the library has to do with an export, by what the types say. */
import { Array } from "effect"
import type { Html } from "effect/ui/html"
import type { Kind, Users } from "./Data.ts"
import { Fact } from "./Facts.ts"
import { NamesInRow } from "./NameList.ts"

// A service's layers are listed above, and what needs it is what most people look for.
const terms = (kind: Kind): ReadonlyArray<readonly [term: string, relation: keyof Users]> => {
  switch (kind) {
    case "service":
      return [
        ["Needed by", "needs"],
        ["Taken by", "takes"],
        ["Held by", "holds"]
      ]
    case "error":
      return [
        ["Given by", "fails"],
        ["Taken by", "takes"],
        ["Held by", "holds"]
      ]
    default:
      return [
        ["Given by", "gives"],
        ["Taken by", "takes"],
        ["Held by", "holds"]
      ]
  }
}

export const UsedBy = <M>(h: Html.H<M>, { kind, users }: { readonly kind: Kind; readonly users: Users }) =>
  Array.flatMap(terms(kind), ([term, relation]) =>
    users[relation].length === 0 ? [] : [Fact(h, term, NamesInRow(h, { names: users[relation], most: 8 }))]
  )
