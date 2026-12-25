/** What there is to say of a workflow as it is set. */
import { Array } from "effect"
import type { Doc, Key } from "../data/Doc.ts"
import { lastOf } from "../data/lastOf.ts"
import type { RecipePage } from "../data/RecipePage.ts"
import { type Finding, findingsOf } from "../describe/findings.ts"
import type { Setup } from "../recipe/Setup.ts"

export const remarksOf = lastOf(
  ({ norms, recipe }: RecipePage, doc: Doc, { settings, workflow }: Setup): ReadonlyArray<Finding> =>
    findingsOf({ workflow, doc, settings, family: recipe.family, norms })
)

/** The ones about any of these inputs. */
export const remarksOn = (remarks: ReadonlyArray<Finding>, keys: ReadonlyArray<Key>): ReadonlyArray<Finding> =>
  Array.filter(remarks, ({ at, fix }) => {
    const about = [
      ...(at?.input === undefined ? [] : [{ node: at.node, key: at.input }]),
      ...Array.map(fix?.values ?? [], ({ of }) => of)
    ]
    return Array.some(about, ({ key, node }) => Array.some(keys, (each) => each.node === node && each.key === key))
  })
