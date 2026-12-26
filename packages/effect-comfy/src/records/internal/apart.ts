/** What sets a run apart from the others. */
import { Array, Option, Order, Predicate, Record } from "effect"
import type { Difference, Twin, Unusual } from "../RunHistory.ts"
import { differencesOf, type Found, isRead, isSameSeed, patchOf, withTheirHelpers } from "./comparing.ts"
import { type Facts, isGood, type Runs } from "./facts.ts"
import { type Pairs, pairsFor } from "./pairing.ts"
import { textOf } from "./values.ts"

interface Other {
  readonly facts: Facts
  readonly pairs: Pairs
}

// The runs of the same workflow that worked. Of texts that were hidden with another key, one can't
// tell whether they are the same. Several runs of one prompt are the same result, and count once.
const comparable = ({ byId }: Runs, own: Facts): ReadonlyArray<Other> => {
  const pairsWith = pairsFor(own)
  const prompts = new Set([own.run.promptId])
  return Array.flatMap(Array.fromIterable(byId.values()), (facts) => {
    const { key, promptId } = facts.run
    const isKnown = promptId !== undefined && prompts.has(promptId)
    if (facts === own || isKnown || !isGood(facts) || key !== own.run.key) {
      return []
    }
    prompts.add(promptId)
    return Option.toArray(Option.map(pairsWith(facts), (pairs) => ({ facts, pairs })))
  })
}

const read = (own: Facts, { facts, pairs }: Other): ReadonlyArray<Found> =>
  Array.filter(differencesOf(own, facts, pairs), (each) => isRead(each))

// Of fewer runs one can't say what most of them do.
const fewest = 3

const isAboutModel = ({ difference, kind }: Found): boolean =>
  kind === "model" || kind === "lora" || Predicate.isTagged(difference, "Nodes")

// What the other runs did, without the ids that they gave to nodes of their own.
const wayOf = (difference: Difference): string =>
  textOf(
    Predicate.isTagged(difference, "Inputs")
      ? difference
      : {
          own: difference.own,
          other: Array.map(withTheirHelpers(difference.other), ({ classType }) => classType),
          readers: Array.map(difference.readers, ({ inputs, node }) => [node, Array.map(inputs, ({ input }) => input)])
        }
  )

/** What a run did in another way than more than half of the others, the most unusual first. */
export const unusualOf = (runs: Runs, own: Facts): ReadonlyArray<Unusual> => {
  const others = comparable(runs, own)
  if (others.length < fewest) {
    return []
  }
  const alike = Array.filter(others, ({ facts }) => facts.models === own.models)
  const closer = alike.length < fewest ? others : alike
  const common = (among: ReadonlyArray<Other>, isMeant: (found: Found) => boolean): ReadonlyArray<Unusual> =>
    Array.flatMap(
      Record.values(
        Array.groupBy(
          Array.filter(
            Array.flatMap(among, (other) => read(own, other)),
            (each) => isMeant(each)
          ),
          ({ difference }) => wayOf(difference)
        )
      ),
      (same) =>
        same.length * 2 > among.length
          ? [
              {
                difference: same[0].difference,
                count: same.length,
                among: among.length,
                patch: Option.getOrUndefined(patchOf(own, [same[0]]))
              }
            ]
          : []
    )
  return Array.sortWith(
    [...common(others, (each) => isAboutModel(each)), ...common(closer, (each) => !isAboutModel(each))],
    ({ among, count }) => -count / among,
    Order.Number
  )
}

/** The runs with the same seed that did one thing in another way. */
export const twinsOf = (runs: Runs, own: Facts): ReadonlyArray<Twin> =>
  Array.flatMap(comparable(runs, own), (other) => {
    const [first, ...rest] = isSameSeed(own, other.facts, other.pairs) ? read(own, other) : []
    return first === undefined || rest.length > 0 ? [] : [{ run: other.facts.run.id, difference: first.difference }]
  })
