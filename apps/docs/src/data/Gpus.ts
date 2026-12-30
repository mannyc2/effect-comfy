/**
 * Graphics cards, and what a recipe takes on each.
 *
 * The speeds are next to an RTX 4090's. They are estimates. Six of the cards ran
 * four workflows each, and next to those runs the speeds are off by 27% on average.
 */
import { Array, Option, Record, Schema } from "effect"
import type { Cost, Measured } from "./Collection.ts"

export const GpuId = Schema.Literals([
  "rtx-3060",
  "rtx-4060",
  "rtx-4070",
  "rtx-3090",
  "rtx-4080",
  "rtx-4090",
  "rtx-5080",
  "rtx-5090",
  "rtx-6000-ada",
  "a100",
  "h100",
  "m3-max"
])
export type GpuId = typeof GpuId.Type

export interface Gpu {
  readonly id: GpuId
  readonly name: string
  /** The name in a sentence, after `on`. */
  readonly called: string
  readonly speed: number
  /** In GB. */
  readonly memory: number
}

const gpu = (id: GpuId, article: "a" | "an", name: string, speed: number, memory: number): Gpu => ({
  id,
  name,
  called: `${article} ${name}`,
  speed,
  memory
})

export const gpus: Array.NonEmptyReadonlyArray<Gpu> = [
  gpu("rtx-3060", "an", "RTX 3060", 0.28, 12),
  gpu("rtx-4060", "an", "RTX 4060", 0.33, 8),
  gpu("rtx-4070", "an", "RTX 4070", 0.5, 12),
  gpu("rtx-3090", "an", "RTX 3090", 0.58, 24),
  gpu("rtx-4080", "an", "RTX 4080", 0.72, 16),
  gpu("rtx-4090", "an", "RTX 4090", 1, 24),
  gpu("rtx-5080", "an", "RTX 5080", 0.8, 16),
  gpu("rtx-5090", "an", "RTX 5090", 1.4, 32),
  gpu("rtx-6000-ada", "an", "RTX 6000 Ada", 0.95, 48),
  gpu("a100", "an", "A100", 1, 40),
  gpu("h100", "an", "H100", 2, 80),
  gpu("m3-max", "an", "M3 Max", 0.15, 64)
]

/** The one that a page starts with, before you say what you have. */
export const usual: GpuId = "rtx-4070"

export const gpuOf = (id: GpuId): Gpu =>
  Option.getOrElse(
    Array.findFirst(gpus, (each) => each.id === id),
    () => gpus[0]
  )

/** The one that a `Cost` is of. */
export const reference: Gpu = gpuOf("rtx-4090")

/** A run on one card. */
export interface Fit {
  /** Seconds, with the model files in memory. */
  readonly seconds: number
  /** Seconds more, the first time. */
  readonly load: number
  /** It is slower than the card is, because a part of the model waits in the computer's memory. */
  readonly squeezed: boolean
  /** It runs at all. */
  readonly fits: boolean
  /** It takes longer than `seconds`: nobody waited for the end. */
  readonly isCut: boolean
  /** Someone ran it on such a card and took the time. */
  readonly isMeasured: boolean
}

/**
 * How many times the memory of a card a workflow can ask for. ComfyUI keeps
 * the part that has no room in the computer's own memory. With 8 GB left on an
 * RTX 4090, 21 of the 23 in `workflows/measured.json` finished and one was stopped after 15 minutes. The largest
 * asked for six times that.
 */
const most = 6

/** How many GB of a model a step gets from the computer's memory in a second, while it computes. */
const moved = 60

type Tried = Measured["smaller"][number]

/** Whether a card has so much memory. A driver keeps some for itself, so one with 16 GB can say that it has 15. */
const hasRoom = (room: number, memory: number): boolean => room + 1 >= memory

/** The run with as much memory as the card has, or the next less that someone tried. */
const triedWith = ({ smaller }: Measured, memory: number, room: number): Option.Option<Tried> =>
  hasRoom(room, Math.min(memory, reference.memory))
    ? Option.none()
    : Option.orElse(
        Array.findFirst(smaller, (each) => hasRoom(room, each.memory)),
        () => Array.last(smaller)
      )

const measuredFit = (cost: Cost, measured: Measured, { id, memory: room, name, speed }: Gpu): Fit => {
  const { load, memory, once, step, steps } = cost
  const alone = once + step * steps
  const like = gpuOf(id)
  // Some cards are sold with less memory than the one that was measured.
  const isWhole = hasRoom(room, like.memory)
  const onCard = Option.filter(Record.get(measured.cards, id), () => isWhole)
  const tried = Option.isSome(onCard) ? Option.none<Tried>() : triedWith(measured, memory, room)
  const times = Option.match(tried, { onNone: () => 1, onSome: (each) => each.times })
  return {
    seconds: Option.match(onCard, { onNone: () => (alone * (times ?? 1)) / speed, onSome: (slower) => alone * slower }),
    load,
    squeezed: !hasRoom(room, memory),
    fits: times !== null && memory <= room * most,
    isCut: Option.exists(tried, ({ isCut }) => isCut === true),
    // Someone's own card goes by the id of the one that is most like it.
    isMeasured: name === like.name && isWhole && (Option.isSome(onCard) || id === reference.id)
  }
}

export const fitOf = (cost: Cost, card: Gpu): Fit => {
  const { load, measured, memory, once, step, steps } = cost
  if (measured !== undefined) {
    return measuredFit(cost, measured, card)
  }
  const over = Math.max(0, memory - card.memory)
  return {
    seconds: (once + step * steps) / card.speed + (steps * over) / moved,
    load,
    squeezed: over > 0,
    fits: memory <= card.memory * most,
    isCut: false,
    isMeasured: false
  }
}
