import { assert, describe, it } from "@effect/vitest"
import { Array, Option, Order } from "effect"
import type { Arrangement } from "../../../src/draw/internal/layout/flow.ts"
import { elsewhere, joined, type Random, recut, type Ties } from "../../../src/draw/internal/layout/moves.ts"

type Edge = readonly [from: string, to: string]

const randomFrom = (seed: number): Random => {
  let state = seed
  return (count) => {
    state = (state * 48_271) % 2_147_483_647
    return state % Math.max(1, count)
  }
}

const tiesOf = (edges: ReadonlyArray<Edge>): Ties => {
  const sidesOf = (pairs: ReadonlyArray<Edge>) =>
    new Map(
      Array.map(
        Array.dedupe(Array.map(pairs, ([id]) => id)),
        (id) =>
          [
            id,
            new Set(
              Array.map(
                Array.filter(pairs, ([own]) => own === id),
                ([, other]) => other
              )
            )
          ] as const
      )
    )
  return { after: sidesOf(edges), before: sidesOf(Array.map(edges, ([from, to]): Edge => [to, from])) }
}

// The column that each part is in, among all, its stack there, and how many are above it in that.
const spotsOf = (arrangement: Arrangement) =>
  new Map(
    Array.flatMap(Array.flatten(arrangement), (stacks, column) =>
      Array.flatMap(stacks, (ids, stack) => Array.map(ids, (id, depth) => [id, { column, stack, depth }] as const))
    )
  )

// Whether what feeds a part is in an earlier column, or above it in one stack.
const isInOrder = (arrangement: Arrangement, edges: ReadonlyArray<Edge>): boolean => {
  const spots = spotsOf(arrangement)
  return Array.every(edges, ([from, to]) => {
    const [start, end] = [spots.get(from), spots.get(to)]
    return (
      start !== undefined &&
      end !== undefined &&
      (start.column < end.column ||
        (start.column === end.column && start.stack === end.stack && start.depth < end.depth))
    )
  })
}

const idsIn = (arrangement: Arrangement) =>
  Array.sort(Array.flatten(Array.flatten(Array.flatten(arrangement))), Order.String)

const columnWritten = (stacks: Arrangement[number][number]): string =>
  Array.join(
    Array.map(stacks, (ids) => Array.join(ids, "-")),
    "+"
  )

const rowWritten = (columns: Arrangement[number]): string =>
  Array.join(
    Array.map(columns, (stacks) => columnWritten(stacks)),
    " "
  )

// An arrangement in short: `a+g b-d / c` has two rows, a and g in one column, and d stacked below b.
const written = (arrangement: Arrangement): string =>
  Array.join(
    Array.map(arrangement, (columns) => rowWritten(columns)),
    " / "
  )

describe("moves", () => {
  // Two ways from a to f, and g on its own.
  const edges: ReadonlyArray<Edge> = [["a", "b"], ["b", "c"], ["c", "f"], ["a", "d"], ["d", "e"], ["e", "f"]] // prettier-ignore
  const ties = tiesOf(edges)
  const start: Arrangement = [[[["a"], ["g"]], [["b"], ["d"]], [["c"], ["e"]], [["f"]]]]

  it("keep every part, once, and no wire runs back, whatever they are given", () => {
    const random = randomFrom(7)
    let now = start
    const seen = new Set<string>()
    for (let made = 0; made < 3000; made += 1) {
      const id = Option.getOrThrow(Array.get(idsIn(start), random(7)))
      const move = { id, ties, random }
      const next = [elsewhere, joined, () => recut(now, random)][made % 3]?.(now, move)
      if (next !== undefined) {
        assert.deepStrictEqual(idsIn(next), idsIn(start))
        assert.isTrue(isInOrder(next, edges), written(next))
        const isFull = Array.every(
          next,
          (row) =>
            row.length > 0 &&
            Array.every(row, (column) => column.length > 0 && Array.every(column, (stack) => stack.length > 0))
        )
        assert.isTrue(isFull, written(next))
        now = next
        seen.add(written(next))
      }
    }
    // They lead to many arrangements, with more rows than one and with stacks.
    assert.isAbove(seen.size, 500)
  })

  it("give nothing where there is nothing to change", () => {
    const random = randomFrom(1)
    const lone: Arrangement = [[[["a"]]]]
    const move = { id: "a", ties: tiesOf([]), random }
    assert.isUndefined(joined(lone, move))
    assert.isUndefined(recut(lone, random))
    assert.deepStrictEqual(elsewhere(lone, move), lone)
  })

  it("stack a part below what feeds it, and never where that would lead a wire back", () => {
    const random = randomFrom(3)
    // The end of a chain can go below the part before it, and not below the first, which feeds that too.
    const chain: Arrangement = [[[["a"]], [["b"]], [["c"]]]]
    const own = tiesOf([["a", "b"], ["b", "c"], ["a", "c"]]) // prettier-ignore
    const found = Array.makeBy(50, () => {
      const next = joined(chain, { id: "c", ties: own, random })
      return next === undefined ? "nothing" : written(next)
    })
    assert.sameMembers(Array.dedupe(found), ["a b-c", "nothing"])
  })
})
