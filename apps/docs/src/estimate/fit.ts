/**
 * How a workflow runs on one machine: how long, and what has no room on the card.
 *
 * ComfyUI 0.50.0 keeps what has no room in the computer's memory, and hands it
 * to the card each time that a step comes by it. How much stays on the card is
 * what is left of it after the room for a step and a little for everything else
 * (`minimum_inference_memory` and `EXTRA_RESERVED_VRAM` in
 * `comfy/model_management.py`).
 */
import { Array, Option, Record } from "effect"
import type { Cost } from "../data/Collection.ts"

export interface Machine {
  /** Of the card, in GB of 2^30 bytes. */
  readonly memory: number
  /** Next to an RTX 4090. */
  readonly speed: number
  /** Of the computer, in GB. */
  readonly ram: number
  /** The computer and the card have one memory between them, as a Mac has. */
  readonly isShared: boolean
  /** What its own runs have told. */
  readonly learned?: Learned
}

/** What the runs on a machine came to. */
export interface Learned {
  /** How much slower than guessed it is: 1.3 for 13 seconds where 10 were guessed. */
  readonly times: number
  /** How many runs that is from. */
  readonly runs: number
  /** The same of the runs of each family of models. */
  readonly families: Readonly<Record<string, { readonly times: number; readonly runs: number }>>
  /** The runs themselves, for a workflow that is one of them. */
  readonly same: ReadonlyArray<{ readonly cost: Cost; readonly seconds: number; readonly runs: number }>
  /** GB that it reads from the disk in a second, if a run had to. */
  readonly disk?: number
}

/** Whose number it is: a guess, one put right by runs on this machine or by runs of this model, or its own time. */
export type Source = "guess" | "machine" | "family" | "itself"

export interface Fit {
  /** Seconds, with the model files in memory. The middle, where it is a guess. */
  readonly seconds: number
  /** Between these two. They are the same for a workflow that has run here. */
  readonly low: number
  readonly high: number
  readonly source: Source
  /** The runs that it goes by. */
  readonly runs: number
  /** Seconds more, the first time. */
  readonly load: number
  /** `slow` if a part that has no room on the card costs more than half of the time again, `no` if it can't run. */
  readonly how: "fits" | "slow" | "no"
  /** GB of the model that wait in the computer's memory. */
  readonly outside: number
  /** The seconds of a run that go into handing them to the card. */
  readonly handing: number
  /** All its files together are more than the computer's memory, so each run reads some from the disk. */
  readonly isReread: boolean
}

/** What ComfyUI leaves free for other programs, in GB: 400 MiB, and 200 more on Windows. */
export const reserve = 0.4

// GB in a second from the computer's memory to the card, over PCIe 4. An older computer has half of it.
const bus = 12
// GB in a second from a disk, until a run has told. An SSD on PCIe 3.
const usualDisk = 2.6
// macOS lets a program have about three quarters of the memory for graphics.
const ofShared = 0.75

const ranges: Readonly<Record<Source, readonly [low: number, high: number]>> = {
  guess: [0.6, 2],
  machine: [0.75, 1.4],
  family: [0.85, 1.2],
  itself: [1, 1]
}
/** How much wider it is where a part of the cost was guessed too. */
const rough = 1.5

/** Of two workflows, or of one set in two ways. Then the time of one is the time of the other. */
export const isSame = (one: Cost, other: Cost): boolean =>
  one.family === other.family &&
  one.files === other.files &&
  one.once === other.once &&
  one.step === other.step &&
  one.steps === other.steps &&
  one.model === other.model

/** The seconds of a step on this machine, by the guess alone. */
export const stepOn = (cost: Cost, machine: Machine): number =>
  cost.step / machine.speed + (cost.looks * outsideOf(cost, machine)) / bus

/** GB of the model that have no room beside what a step needs. */
const outsideOf = ({ model, room }: Cost, { isShared, memory }: Machine): number =>
  isShared ? 0 : Math.max(0, model - Math.max(0, memory - reserve - room))

/** The seconds of a whole run by the guess alone, with its files in memory. */
export const guessOn = (cost: Cost, machine: Machine): number =>
  cost.once / machine.speed + cost.steps * stepOn(cost, machine)

const correctionFor = (
  cost: Cost,
  learned: Learned | undefined
): { readonly source: Source; readonly times: number; readonly runs: number } => {
  if (learned === undefined || learned.runs === 0) {
    return { source: "guess", times: 1, runs: 0 }
  }
  return Option.match(Option.flatMap(Option.fromUndefinedOr(cost.family), (name) => Record.get(learned.families, name)), {
    onNone: () => ({ source: "machine", times: learned.times, runs: learned.runs }),
    onSome: ({ runs, times }) => ({ source: "family", times, runs })
  })
}

export const fitOf = (cost: Cost, machine: Machine): Fit => {
  const { isShared, learned, memory, ram } = machine
  const outside = outsideOf(cost, machine)
  const handing = (cost.steps * cost.looks * outside) / bus
  const disk = learned?.disk ?? usualDisk
  const isReread = !isShared && cost.files > ram
  const reading = isReread ? (cost.files - ram) / disk : 0
  const computing = guessOn(cost, machine) - handing
  const own = Array.findFirst(learned?.same ?? [], (each) => isSame(each.cost, cost))
  const { runs, source, times } = Option.match(own, {
    onNone: () => correctionFor(cost, learned),
    onSome: (each) => ({ source: "itself" as const, times: 1, runs: each.runs })
  })
  const seconds = Option.match(own, {
    onNone: () => (computing + handing) * times + reading,
    onSome: (each) => each.seconds
  })
  const [low, high] = ranges[source]
  const wider = cost.isRough === true && source !== "itself" ? rough : 1
  const cannot = isShared ? cost.memory > memory * ofShared : cost.room + reserve > memory
  return {
    seconds,
    low: (seconds * low) / wider,
    high: seconds * high * wider,
    source,
    runs,
    load: cost.files / disk,
    how: cannot ? "no" : isReread || handing > computing / 2 ? "slow" : "fits",
    outside,
    handing: handing * times,
    isReread
  }
}
