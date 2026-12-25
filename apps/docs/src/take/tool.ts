/** A workflow as an agent sees it: a tool with a name, what it is for, and what it takes. */
import { Array, Predicate } from "effect"
import { parametersOf, saidOf } from "./file.ts"
import type { Picked } from "./fn.ts"
import { kebabCase } from "./names.ts"
import { isOfFiles, type Offer } from "./offers.ts"

export interface Taken {
  /** The input that it sets, by its id. */
  readonly id: string
  readonly name: string
  /** What it can be, in words. */
  readonly kind: string
  readonly says: string
}

export interface AgentTool {
  readonly name: string
  readonly about: string
  readonly takes: ReadonlyArray<Taken>
}

/** What a value can be, in words. */
export const kindOf = ({ media, setting, value }: Offer): string =>
  media !== undefined
    ? "file"
    : setting?.type === "COMBO"
      ? isOfFiles(setting)
        ? "name of a file"
        : setting.choices === undefined
          ? "one of a list"
          : `one of ${setting.choices.length}`
      : Predicate.isString(value)
        ? "text"
        : Predicate.isBoolean(value)
          ? "true or false"
          : setting?.type === "INT"
            ? "whole number"
            : "number"

export const toolOf = (name: string, about: string, picked: ReadonlyArray<Picked>): AgentTool => ({
  name: kebabCase(name),
  about,
  takes: Array.map(parametersOf(picked), (parameter) => ({
    id: parameter.offer.id,
    name: parameter.name,
    kind: kindOf(parameter.offer),
    says: saidOf(parameter, picked)
  }))
})
