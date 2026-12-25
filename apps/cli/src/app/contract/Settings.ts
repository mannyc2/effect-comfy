/**
 * The settings of a run, for the page and the server alike: what each is
 * called, what they are with some values changed, and how two runs differ.
 */
import { Array, Equal, Option, Record } from "effect"
import type { Template } from "effect-comfy/workflow"
import type { Change, Label, Values } from "./AppSchema.ts"

/** What an input is called: `Sampler`, `steps`. */
export const labelOf = ({ classType, input, title }: Template.Parameter): Label => ({
  node: title ?? classType,
  input
})

export const labelsOf = (parameters: ReadonlyArray<Template.Parameter>): Record.ReadonlyRecord<string, Label> =>
  Record.fromEntries(Array.map(parameters, (parameter) => [parameter.address, labelOf(parameter)] as const))

const isJson = (value: unknown): value is Values[string] => value !== undefined

/** Every value a run has: the workflow's own, and `edits` in place of those they are for. */
export const settingsOf = (parameters: ReadonlyArray<Template.Parameter>, edits: Values): Values =>
  Record.fromEntries(
    Array.getSomes(
      Array.map(parameters, ({ address, value }) =>
        Option.map(
          Option.orElse(Record.get(edits, address), () => Option.liftPredicate(value, isJson)),
          (chosen) => [address, chosen] as const
        )
      )
    )
  )

/** How `after` differs from `before`, in the order of `labels`. */
export const changesOf = (
  labels: Record.ReadonlyRecord<string, Label>,
  before: Values,
  after: Values
): ReadonlyArray<Change> =>
  Array.getSomes(
    Array.map(Record.toEntries(labels), ([address, label]) => {
      const was = Record.get(before, address)
      const is = Record.get(after, address)
      return Equal.equals(was, is)
        ? Option.none()
        : Option.some({ address, label, before: Option.getOrUndefined(was), after: Option.getOrUndefined(is) })
    })
  )
