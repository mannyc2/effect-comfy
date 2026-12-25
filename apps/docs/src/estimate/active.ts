/** The nodes that a run comes by. Behind a switch that is off, nothing is loaded and nothing runs. */
import { Array, HashSet, Option, Record } from "effect"
import { type Api, inputOf, linkIn, valueOf } from "./settings.ts"

/** The ids of the nodes that a node takes something from. */
const before = (api: Api, nodeId: string): ReadonlyArray<string> =>
  Option.match(Record.get(api, nodeId), {
    onNone: () => [],
    onSome: ({ class_type: classType, inputs }) => {
      const off =
        classType === "ComfySwitchNode"
          ? Option.map(valueOf(api, nodeId, "switch"), (on) => (on === true ? "on_false" : "on_true"))
          : Option.none()
      return Array.flatMap(Record.keys(inputs), (key) =>
        Option.contains(off, key)
          ? []
          : Option.toArray(
              Option.map(
                Option.flatMap(inputOf(api, nodeId, key), (value) => linkIn(value)),
                (link) => link.nodeId
              )
            )
      )
    }
  })

export const activeOf = (api: Api): Api => {
  const taken = HashSet.fromIterable(
    Array.flatMap(Record.values(api), ({ inputs }) =>
      Array.flatMap(Record.values(inputs), (value) => Option.toArray(Option.map(linkIn(value), ({ nodeId }) => nodeId)))
    )
  )
  const ends = Array.filter(Record.keys(api), (id) => !HashSet.has(taken, id))
  const reach = (found: HashSet.HashSet<string>, id: string): HashSet.HashSet<string> =>
    HashSet.has(found, id) ? found : Array.reduce(before(api, id), HashSet.add(found, id), reach)
  const active = Array.reduce(ends, HashSet.empty<string>(), reach)
  return Record.filter(api, (_, id) => HashSet.has(active, id))
}
