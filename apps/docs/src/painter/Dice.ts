/**
 * Chance that a seed decides. Every roll has a name, so a new one anywhere in
 * the painter leaves all others as they were, and so does the order they are
 * made in.
 */
import { Array, Option, String } from "effect"

export interface Dice {
  /** A number from 0 up to 1. */
  readonly roll: (name: string) => number
  /** A number from `low` up to `high`. */
  readonly between: (name: string, low: number, high: number) => number
  /** Whether something with this chance happens. */
  readonly chance: (name: string, odds: number) => boolean
  readonly pick: <A>(name: string, choices: Array.NonEmptyReadonlyArray<A>) => A
  /** Other dice, for one of several things of a kind. */
  readonly of: (name: string) => Dice
}

/** FNV-1a: a whole number below 2^32 for a text. */
export const hash = (text: string, start = 0x811c9dc5): number =>
  Array.reduce(Array.fromIterable(text), start, (state, letter) =>
    Math.imul(state ^ Option.getOrElse(String.codePointAt(letter, 0), () => 0), 0x01000193)
  ) >>> 0

// The last step of MurmurHash3, which spreads what differs in a few bits over all of them.
const spread = (value: number): number => {
  const a = Math.imul(value ^ (value >>> 16), 0x85ebca6b)
  const b = Math.imul(a ^ (a >>> 13), 0xc2b2ae35)
  return (b ^ (b >>> 16)) >>> 0
}

/** The dice of a seed, up to 2^53. */
export const dice = (seed: number, path = ""): Dice => {
  const whole = Math.abs(Math.trunc(seed))
  const low = whole >>> 0
  const high = Math.floor(whole / 2 ** 32) >>> 0
  const roll = (name: string) =>
    spread(hash(`${path}/${name}`, spread(low ^ 0x9e3779b9) ^ Math.imul(high + 1, 0x85ebca6b))) / 2 ** 32
  return {
    roll,
    between: (name, from, to) => from + (to - from) * roll(name),
    chance: (name, odds) => roll(name) < odds,
    pick: (name, choices) =>
      Option.getOrElse(Array.get(choices, Math.floor(roll(name) * choices.length)), () => choices[0]),
    of: (name) => dice(seed, `${path}/${name}`)
  }
}
