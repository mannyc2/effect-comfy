/** What a run takes on your card, in the words of a page’s lead. */
import type { Cost } from "../data/Collection.ts"
import { fitOf, type Gpu } from "../data/Gpus.ts"
import { spoken } from "../data/Time.ts"

export const gigabytes = (value: number): string => `${value < 10 ? Math.round(value * 10) / 10 : Math.round(value)} GB`

/** Goes after how long a run takes, once someone has changed that. */
export const sinceOf = (now: Cost, before: Cost, gpu: Gpu): string => {
  const [one, other] = [fitOf(now, gpu), fitOf(before, gpu)]
  const was = spoken(other.seconds)
  return !one.fits || !other.fits || was === spoken(one.seconds)
    ? ""
    : `, ${one.seconds > other.seconds ? "up" : "down"} from ${was} before your changes`
}

export const memoryOf = (cost: Cost, gpu: Gpu): string => {
  const { memory } = cost
  const { fits, squeezed } = fitOf(cost, gpu)
  return !fits
    ? `It needs ${gigabytes(memory)} of memory, too much for a card with ${gpu.memory}.`
    : squeezed
      ? `It asks for ${gigabytes(memory)} of memory. Your card has ${gpu.memory}, so a part of the model waits outside, and that takes time.`
      : `It uses ${gigabytes(memory)} of your ${gpu.memory} GB of memory.`
}
