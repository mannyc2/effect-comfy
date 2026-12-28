/** Pairs the parts of two runs' time, so that each can be held against the other. */
import { Array, Match, Option, Order, Predicate } from "effect"
import type { Part, PartChange, Spent, Where } from "../RunInside.ts"

// What a part is, and of what: the model that was loaded, or what a node waited for.
const subjectOf = (part: Part): string =>
  Match.valueTags(part, {
    Between: () => "between",
    Busy: ({ what }) => `busy ${what}`,
    Loading: ({ files, kind }) => `loading ${Option.getOrElse(Array.last(files), () => kind)}`,
    Moving: ({ kind }) => `moving ${kind}`,
    Steps: () => "steps",
    Work: () => "work"
  })

const whereIs = (part: Part): Where | undefined =>
  Predicate.isTagged(part, "Loading") || Predicate.isTagged(part, "Between") ? undefined : part.node

// The same model in two runs is one part, whichever nodes it held up.
const isAlike = (one: Part, other: Part): boolean =>
  subjectOf(one) === subjectOf(other) && whereIs(one)?.classType === whereIs(other)?.classType

const isSame = (one: Part, other: Part): boolean => isAlike(one, other) && whereIs(one)?.node === whereIs(other)?.node

/** The parts of both runs, those that differ the most first. */
export const changesOf = (before: Spent, after: Spent): ReadonlyArray<PartChange> => {
  const open = [...after.parts]
  const take = (isIt: (other: Part) => boolean): Part | undefined =>
    Option.getOrUndefined(
      Option.map(
        Array.findFirstIndex(open, (other) => isIt(other)),
        (index) => open.splice(index, 1)[0]
      )
    )
  // A workflow that was numbered anew has the same nodes under other ids, once those with equal ids are paired.
  const same = Array.map(before.parts, (part) => ({ part, other: take((other) => isSame(part, other)) }))
  const pairs = Array.map(same, ({ other, part }) => ({
    before: part,
    after: other ?? take((each) => isAlike(part, each))
  }))
  return Array.sortWith(
    Array.map([...pairs, ...Array.map(open, (part) => ({ before: undefined, after: part }))], (pair) => ({
      ...pair,
      difference: (pair.after?.ms ?? 0) - (pair.before?.ms ?? 0)
    })),
    ({ difference }) => -Math.abs(difference),
    Order.Number
  )
}
