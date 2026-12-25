/** Wires that go by way of a switch, or of another node that gives back what it gets. */
import { Array } from "effect"
import type { Flow } from "./Data.ts"

type Wire = Flow["wires"][number]
type Source = readonly [node: number, output: number]

/** The wires, and with them those that a switch is in the middle of, as if they went straight. */
export const withStraight = (
  wires: ReadonlyArray<Wire>,
  /** Whether a node gives back what comes to this input of it. */
  isPassing: (node: number, key: string) => boolean
): ReadonlyArray<Wire> => {
  const into = (node: number): ReadonlyArray<Wire> =>
    Array.filter(wires, (wire) => wire[2] === node && isPassing(node, wire[3]))
  const sourcesOf = (node: number, seen: ReadonlyArray<number>): ReadonlyArray<Source> =>
    Array.flatMap(into(node), ([from, output]): ReadonlyArray<Source> => {
      // A loop gives something back to where it came from.
      if (seen.includes(from)) {
        return []
      }
      return into(from).length > 0 ? sourcesOf(from, [...seen, from]) : [[from, output]]
    })
  const bySwitch = Array.filter(wires, (wire) => into(wire[0]).length > 0 && into(wire[2]).length === 0)
  return [
    ...wires,
    ...Array.flatMap(bySwitch, ([from, , to, key]) =>
      Array.map(sourcesOf(from, [from]), ([node, output]): Wire => [node, output, to, key])
    )
  ]
}
