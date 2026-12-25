/** The three parts of a run that need the card's memory one after the other, and how much of each has room. */
import { Array } from "effect"
import type { Cost } from "../data/Collection.ts"
import { spoken } from "../data/Time.ts"
import type { Gpu } from "../data/Gpus.ts"
import { type Fit, reserve } from "../estimate/fit.ts"

export interface Phase {
  readonly name: string
  /** GB that work needs beside the files, which is always on the card. */
  readonly room: number
  /** GB of files. */
  readonly files: number
  /** GB of the two that have no room on the card. */
  readonly over: number
  /** It is done a tile at a time, since it has no room at once. */
  readonly isTiled: boolean
}

export const phasesOf = (cost: Cost, { isShared, memory }: Gpu): ReadonlyArray<Phase> => {
  const kept = isShared ? 0 : reserve
  const phase = (name: string, files: number, room: number): Phase => ({
    name,
    files,
    room: room + kept,
    over: Math.max(0, files + room + kept - memory),
    isTiled: false
  })
  // As much as reading a prompt is given, whatever the prompt.
  const least = 0.8
  const pixels = phase("Making the pixels", 0, cost.decoding)
  return [
    phase("Reading the prompt", Math.max(0, cost.words - least), least),
    phase("Making it", cost.model, cost.room),
    { ...pixels, over: 0, isTiled: pixels.over > 0 }
  ]
}

const gigabytes = (value: number): string => `${value < 10 ? Math.round(value * 10) / 10 : Math.round(value)} GB`

/** What the drawing comes to: what waits outside the card, and what that costs. */
export const memorySaid = (cost: Cost, { handing, how, isReread, outside }: Fit, gpu: Gpu): string => {
  const { isShared, memory, ram } = gpu
  if (how === "no") {
    const [reading, making] = [cost.words, cost.model + cost.room]
    return isShared
      ? `${reading > making ? "Reading the prompt" : "Making it"} needs ${gigabytes(Math.max(reading, making))} at once. macOS gives a program about three quarters of the ${memory} GB.`
      : `A step needs ${gigabytes(cost.room)} to work in, beside the model. That is more than the ${memory} GB of the card. A smaller or shorter result needs less.`
  }
  const waits =
    outside < 0.05
      ? isShared || cost.words <= memory
        ? "All that it needs at a time has room."
        : "The model has room. What reads the prompt has not, but it runs only once."
      : `${gigabytes(outside)} of the model wait in the computer’s memory, and go to the card at each step. That takes ${spoken(handing)} of the time.`
  return isReread
    ? `${waits} All its files are ${gigabytes(cost.files)}, more than the computer’s ${ram} GB, so each run reads some from the disk again.`
    : waits
}

export const widest = (phases: ReadonlyArray<Phase>, memory: number): number =>
  Math.max(memory, ...Array.map(phases, ({ files, isTiled, room }) => (isTiled ? memory : files + room)))
