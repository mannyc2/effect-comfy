/** What of a demo can be changed, each by its name, and of a type that what reads it knows. */
import { Array, Option, Predicate, Record, Schema, String } from "effect"
import { Value } from "../data/Doc.ts"

/** How it is changed where it stands in the code. */
export const Kind = Schema.TaggedUnion({
  /** The options name something else in the code, or they are words, in quotes. */
  OneOf: { options: Schema.Array(Schema.String), areNames: Schema.Boolean },
  YesNo: {},
  Words: {},
  Amount: {
    min: Schema.optionalKey(Schema.Finite),
    max: Schema.optionalKey(Schema.Finite),
    step: Schema.optionalKey(Schema.Finite)
  }
})
export type Kind = typeof Kind.Type

export interface Knob<A extends Value = Value> {
  readonly name: string
  /** What it is until someone changes it. */
  readonly value: A
  readonly kind: Kind
  readonly is: (value: unknown) => value is A
}

/** One of a few words, the first of them to begin with. */
export const oneOf = <const Options extends Array.NonEmptyReadonlyArray<string>>(
  name: string,
  options: Options,
  { areNames = false }: { readonly areNames?: boolean } = {}
): Knob<Options[number]> => ({
  name,
  value: Array.headNonEmpty(options),
  kind: { _tag: "OneOf", options, areNames },
  is: Schema.is(Schema.Literals(options))
})

export const yesNo = (name: string, value = false): Knob<boolean> => ({
  name,
  value,
  kind: { _tag: "YesNo" },
  is: Schema.is(Schema.Boolean)
})

export const words = (name: string, value: string): Knob<string> => ({
  name,
  value,
  kind: { _tag: "Words" },
  is: Schema.is(Schema.String)
})

export const amount = (
  name: string,
  value: number,
  range: Omit<typeof Kind.cases.Amount.Type, "_tag"> = {}
): Knob<number> => ({
  name,
  value,
  kind: { _tag: "Amount", ...range },
  is: Schema.is(Schema.Finite)
})

/** Words as code writes them. */
const quoted = (value: string): string => `"${String.replaceAll(value, /["\\]/g, "\\$&")}"`

/** A value as code writes it. */
export const writtenAs = ({ kind }: Knob, value: Value): string =>
  Predicate.isString(value) && !(Kind.guards.OneOf(kind) && kind.areNames) ? quoted(value) : `${value}`

/** What the knobs of a demo are set to, where that isn't what they begin with. */
export const Settings = Schema.Record(Schema.String, Value)
export type Settings = typeof Settings.Type

export const read = <A extends Value>(settings: Settings, knob: Knob<A>): A =>
  Option.getOrElse(
    Option.filter(Record.get(settings, knob.name), (value) => knob.is(value)),
    () => knob.value
  )

/** A knob with a value of its own, for a picture of a state. */
export const to = <A extends Value>({ name }: Knob<A>, value: NoInfer<A>): Settings => ({ [name]: value })
