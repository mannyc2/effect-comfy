/** What a node has in its inputs when someone starts with it. */
import { Array, Option, Record } from "effect"
import type { Value } from "../../data/Doc.ts"
import type { Field } from "./Data.ts"

type Start = Pick<Field, "choices" | "type" | "usual" | "values">

/** Where ComfyUI has nothing to begin with, such as the name of a model, it is what most people have there. */
const startOf = ({ choices, type, usual, values }: Start): Option.Option<Value> =>
  Option.fromUndefinedOr(usual).pipe(
    Option.orElse(() => Option.map(Array.head(values), ({ value }) => value)),
    Option.orElse(() => (choices === undefined ? Option.none() : Array.head(choices))),
    Option.orElse(() => (type === "STRING" ? Option.some("") : Option.none()))
  )

export const startValues = (fields: ReadonlyArray<Start & Pick<Field, "key">>): Readonly<Record<string, Value>> =>
  Record.getSomes(Record.fromEntries(Array.map(fields, (field) => [field.key, startOf(field)] as const)))
