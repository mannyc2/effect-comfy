/** The answers to what someone typed: a few of each area, and first those of the area with the best one. */
import { Array, Option, Order } from "effect"
import type { AreaId, Entry } from "./Entry.ts"
import { rank } from "./rank.ts"

export interface Area {
  readonly id: AreaId
  readonly entries: ReadonlyArray<Entry>
}

/** How many there are to see of an area. The first one has room for more, when no other has an answer as good. */
const most = { first: 8, equal: 5, other: 4 }

interface Scored {
  readonly entry: Entry
  readonly score: number
}

const byScore = Order.mapInput(Order.Number, ({ score }: Scored) => score)

export const resultsOf = (typed: string, areas: ReadonlyArray<Area>): ReadonlyArray<Area> => {
  const score = rank(typed)
  const scored = Array.flatMap(areas, ({ entries, id }) => {
    const found = Array.sort(
      Array.flatMap(entries, (entry) => {
        const at = score(entry)
        return Option.isSome(at) ? [{ entry, score: at.value }] : []
      }),
      byScore
    )
    const [best] = found
    return best === undefined ? [] : [{ id, found, best: best.score }]
  })
  const areasByBest = Array.sortWith(scored, ({ best }) => Math.floor(best), Order.Number)
  const [first, second] = areasByBest
  const isAlone = first !== undefined && (second === undefined || Math.floor(first.best) < Math.floor(second.best))
  return Array.map(areasByBest, ({ found, id }, index) => ({
    id,
    entries: Array.map(found.slice(0, index > 0 ? most.other : isAlone ? most.first : most.equal), ({ entry }) => entry)
  }))
}
