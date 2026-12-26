/** What a run takes on your card, in the words of a page’s lead. */
import { Array, Option } from "effect"
import type { Cost, Measured } from "../data/Collection.ts"
import { fitOf, type Gpu, gpuOf, reference } from "../data/Gpus.ts"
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

/** Of a workflow that someone ran, with all of a card's memory and with less. */
const memoryMeasured = (cost: Cost, { computer, smaller }: Measured, gpu: Gpu): string => {
  const { fits, squeezed } = fitOf(cost, gpu)
  const [used, beside] = [gigabytes(cost.memory), gigabytes(computer)]
  if (!fits) {
    const least = Array.findLast(smaller, ({ times }) => times !== null)
    return `It ran with ${Option.getOrElse(least, () => reference).memory} GB of memory, and ${gpu.memory} GB is too little.`
  }
  if (squeezed) {
    return `It can use ${used} of memory. Your card has ${gpu.memory}, so a part of the model waits in the computer’s own memory. ComfyUI takes ${beside} of that.`
  }
  // It took all there was, so nobody knows how much more it would have taken.
  return cost.memory > reference.memory - 2 && gpu.memory > reference.memory
    ? `It fills a card with ${reference.memory} GB of memory, and can use more of your ${gpu.memory}. It also takes ${beside} of the computer’s own.`
    : `It uses ${used} of your ${gpu.memory} GB of memory, and ${beside} of the computer’s own.`
}

export const memoryOf = (cost: Cost, gpu: Gpu): string => {
  const { measured, memory } = cost
  if (measured !== undefined) {
    return memoryMeasured(cost, measured, gpu)
  }
  const { fits, squeezed } = fitOf(cost, gpu)
  return !fits
    ? `It needs ${gigabytes(memory)} of memory, too much for a card with ${gpu.memory}.`
    : squeezed
      ? `It asks for ${gigabytes(memory)} of memory. Your card has ${gpu.memory}, so a part of the model waits outside, and that takes time.`
      : `It uses ${gigabytes(memory)} of your ${gpu.memory} GB of memory.`
}

/** How long a run takes, as it goes on after a card or the like: `it takes 4 seconds`. */
export const timeOf = (cost: Cost, gpu: Gpu, isSet: boolean): string => {
  const { isCut, isMeasured, seconds } = fitOf(cost, gpu)
  return `it ${isMeasured && !isSet ? "takes" : "should take"} ${isCut ? "more than " : ""}${spoken(seconds)}`
}

/** Where the numbers of a page are from. `isSet` when someone set the workflow to something else than was measured. */
export const originOf = (cost: Cost, gpu: Gpu, isSet: boolean): string => {
  if (cost.measured === undefined) {
    return "The time and the memory are estimates, since we haven’t measured this workflow."
  }
  const { fits, isMeasured } = fitOf(cost, gpu)
  return isMeasured && !isSet
    ? `We measured this time on a rented ${gpuOf(gpu.id).name}.`
    : `We measured this workflow on a rented ${reference.name}${
        fits ? ", and the time here is an estimate from that" : ", also with less of its memory"
      }.`
}
