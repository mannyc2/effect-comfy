/**
 * The steps a node reports while it runs, for `ComfyTrace` and the run
 * records. A loop's copies of a node, and the nodes it expanded into, may each
 * show a progress bar, so the bars are kept by ComfyUI's own ids.
 */
import { Array, Option, Record } from "effect"

export interface Bar {
  readonly value: number
  readonly max: number
}

/** Readings of a node's bars, with their times on a clock of the caller's. */
export interface Steps<At> {
  /** The steps of the bars that others have replaced. */
  readonly earlier: number
  readonly bars: Record.ReadonlyRecord<string, Bar>
  /** The first reading: the time before it, a sampler loading its model, is no step's. */
  readonly first: { readonly steps: number; readonly at: At } | undefined
  readonly lastAt: At
}

/** No reading yet, of a node that started at `at`. */
export const none = <At>(at: At): Steps<At> => ({ earlier: 0, bars: {}, first: undefined, lastAt: at })

/** The steps done, over each of the bars. */
export const total = (steps: Pick<Steps<unknown>, "bars" | "earlier">): number =>
  Array.reduce(Record.values(steps.bars), steps.earlier, (sum, bar) => sum + bar.value)

/**
 * Adds a reading of `source`, ComfyUI's id. A bar of another length, or one
 * that went back, is its next bar.
 */
export const read = <At>(steps: Steps<At>, source: string, { max, value }: Bar, at: At): Steps<At> => {
  const replaced = Option.filter(Record.get(steps.bars, source), (bar) => max !== bar.max || value < bar.value)
  const earlier = steps.earlier + Option.match(replaced, { onNone: () => 0, onSome: (bar) => bar.value })
  const bars = Record.set(steps.bars, source, { value, max })
  return { earlier, bars, first: steps.first ?? { steps: total({ earlier, bars }), at }, lastAt: at }
}
