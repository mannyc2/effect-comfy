/**
 * What a difference between two runs can do to the time that a node takes, and what
 * telling that has in common with telling what it does to the memory.
 */
import { Array, Option, Predicate } from "effect"
import { classesOf, type Found } from "./comparing.ts"
import { type Facts, upstream } from "./facts.ts"
import { isApplied, isInstant, isOnlyTold, stuffOf } from "./inputs.ts"
import { callsPerStep } from "./samplers.ts"
import { isNumber, type Json } from "./values.ts"

/**
 * The nodes whose size counts for one: what it works on comes from them. A picture
 * that a ControlNet is given has a size of its own, and the sampler does not work
 * on that.
 */
export const sizing = ({ byId }: Facts, id: string): ReadonlySet<string> =>
  upstream(byId, [id], (input) => stuffOf(input) === "picture")

/** Whether a difference is about one of these nodes. */
export const isAbout = ({ about }: Found, nodes: ReadonlySet<string>): boolean =>
  Array.some(about, (id) => nodes.has(id))

/** Whether all the nodes that only one of the runs has are of such a class. */
export const areAll = (found: Found, isMeant: (classType: string) => boolean): boolean =>
  Predicate.isTagged(found.difference, "Nodes") && Array.every(classesOf(found), (classType) => isMeant(classType))

/** Whether a difference is in a text that the node itself was given. What it does with that, nobody else knows. */
export const isOwnText = ({ about, kind }: Found, node: string | undefined): boolean =>
  kind === "words" && node !== undefined && Array.contains(about, node)

/** Whether something is applied that the other run did without. */
export const isAdded = ({ difference }: Found): boolean =>
  Predicate.isTagged(difference, "Nodes")
    ? difference.own.length > 0 && difference.other.length === 0
    : isApplied(difference.inputs[0].own) && !isApplied(difference.inputs[0].other)

/** Whether a difference can be the reason. `maybe` is not enough to put the blame on it. */
export type Say = "maybe" | "no" | "yes"

/**
 * A run that asks for less than this many times as much did not fail or take long for it: 1024 x 1024 is
 * a little more than 1152 x 896.
 */
export const clearly = 1.1

/** Whether a difference can change how large a picture is, and so how long all that comes after it takes. */
export const canResize = ({ kind }: Found): boolean => /^(?:amount|missing|model|nodes|other|portion)$/.test(kind)

const unknown = () => undefined
const once = () => 1

// What each of the runs gave the one input that differs.
const givenOf = ({ difference }: Found): readonly [own: Json | undefined, other: Json | undefined] =>
  Predicate.isTagged(difference, "Inputs")
    ? [difference.inputs[0].own, difference.inputs[0].other]
    : [undefined, undefined]

const guidanceTime = (found: Found): number | undefined => {
  const [own, other] = givenOf(found)
  return isNumber(own) && isNumber(other) ? (own !== 1 && other === 1 ? 2 : 1) : undefined
}

const callsOf = (name: Json | undefined): Option.Option<number> =>
  Predicate.isString(name) ? callsPerStep(name) : Option.none()

const samplerTime = (found: Found): number | undefined => {
  const [own, other] = givenOf(found)
  return Option.getOrUndefined(Option.zipWith(callsOf(own), callsOf(other), (mine, theirs) => mine / theirs))
}

const addedTime = (found: Found): number | undefined => (isAdded(found) ? undefined : 1)

const oneIfAll =
  (isMeant: (classType: string) => boolean) =>
  (found: Found): number | undefined =>
    areAll(found, isMeant) ? 1 : undefined

const amountTime = (found: Found, sizes: ReadonlySet<string>): number | undefined => {
  const { ratio } = found
  if (Number.isNaN(ratio) || (ratio >= clearly && !isAbout(found, sizes))) {
    return undefined
  }
  // Each part of a picture looks at all the others, so twice as many take up to four times as long.
  return ratio < clearly ? 1 : ratio ** 2
}

const times: Record<Found["kind"], (found: Found, sizes: ReadonlySet<string>) => number | undefined> = {
  amount: amountTime,
  guidance: guidanceTime,
  look: once,
  lora: addedTime,
  // With one condition less there is less to do.
  missing: oneIfAll((classType) => isOnlyTold(classType)),
  model: unknown,
  name: once,
  nodes: oneIfAll((classType) => isInstant(classType)),
  other: unknown,
  portion: unknown,
  sampler: samplerTime,
  scheduler: once,
  steps: once,
  strength: addedTime,
  words: once
}

/**
 * How many times as long a step of a node takes for a difference, at most. It is 1
 * for one that takes no time, and `undefined` when nobody knows.
 */
export const mostPerStep = (found: Found, sizes: ReadonlySet<string>): number | undefined =>
  times[found.kind](found, sizes)
