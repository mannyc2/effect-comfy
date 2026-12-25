/** What turns one workflow into another: the parts it gains and loses, and the settings that differ. */
import { Array, Option, Record } from "effect"
import type { Difference, Settings } from "../data/Collection.ts"

export interface Compared {
  readonly parts: ReadonlyArray<string>
  readonly settings: Settings
  readonly family?: string | undefined
}

// What a step looks at goes with the guidance, so it is no difference of its own.
const words: Readonly<Record<Exclude<keyof Settings, "compared">, string>> = {
  steps: "steps",
  guidance: "guidance",
  sampler: "sampler",
  scheduler: "scheduler",
  width: "width",
  height: "height",
  frames: "frames"
}

export const changesBetween = (from: Compared, to: Compared) => {
  const settings = Array.flatMap(Record.toEntries(words), ([key, setting]): ReadonlyArray<Difference> => {
    const [before, after] = [from.settings[key], to.settings[key]]
    return before === after
      ? []
      : [
          {
            setting,
            ...Record.getSomes({ from: Option.fromUndefinedOr(before), to: Option.fromUndefinedOr(after) })
          }
        ]
  })
  const family: ReadonlyArray<Difference> =
    from.family === to.family || from.family === undefined || to.family === undefined
      ? []
      : [{ setting: "model", from: from.family, to: to.family }]
  return {
    adds: Array.difference(to.parts, from.parts),
    drops: Array.difference(from.parts, to.parts),
    differences: [...family, ...settings]
  }
}
