import { Array, Hash, Option, Order, Predicate, Record, Schema } from "effect"
import type { ApiNode } from "../../src/workflow/ApiWorkflow.ts"

const encodeJson = Schema.encodeOption(Schema.fromJsonString(Schema.Unknown))

/** The title a node holds, if any. */
export const titleOf = ({ _meta: meta }: ApiNode): string | null | undefined => meta?.title

const byName = Order.mapInput(Order.String, ([name]: readonly [string, unknown]) => name)

/**
 * A workflow without its ids, which `Graph.build` numbers anew: each node as
 * its class, title and inputs (in order of name), a link naming its source by
 * the hash of the source's own form, sorted. Two workflows that differ only
 * in their ids have the same.
 */
export const canonical = (workflow: Readonly<Record<string, ApiNode>>): ReadonlyArray<string> => {
  const forms = new Map<string, string>()
  const form = (id: string): string => {
    const known = forms.get(id)
    if (known !== undefined) {
      return known
    }
    const made = Option.match(Record.get(workflow, id), {
      onNone: () => `missing ${id}`,
      onSome: (node) => {
        const inputs = Array.map(Array.sort(Record.toEntries(node.inputs), byName), ([name, value]) => [
          name,
          Array.isArray(value) && value.length === 2 && Predicate.isString(value[0]) && Record.has(workflow, value[0])
            ? ["link", Hash.string(form(value[0])), value[1]]
            : value
        ])
        return Option.getOrElse(encodeJson([node.class_type, titleOf(node) ?? null, inputs]), () => "?")
      }
    })
    forms.set(id, made)
    return made
  }
  return Array.sort(
    Array.map(Record.keys(workflow), (id) => form(id)),
    Order.String
  )
}
