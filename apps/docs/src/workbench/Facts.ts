/** How much memory a run takes on your card, in the words of a page's lead. */
import type { Cost } from "../data/Collection.ts"
import { fitOf, type Gpu } from "../data/Gpus.ts"

export const gigabytes = (value: number): string => `${value < 10 ? Math.round(value * 10) / 10 : Math.round(value)} GB`

export const memoryOf = (cost: Cost, gpu: Gpu): string => {
  const { memory } = cost
  const { fits, squeezed } = fitOf(cost, gpu)
  return !fits
    ? `It needs ${gigabytes(memory)} of memory, too much for a card with ${gpu.memory}.`
    : squeezed
      ? `It asks for ${gigabytes(memory)} of memory. Your card has ${gpu.memory}, so a part of the model waits outside, and that takes time.`
      : `It uses ${gigabytes(memory)} of your ${gpu.memory} GB of memory.`
}
