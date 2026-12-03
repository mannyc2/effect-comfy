/**
 * Tagged unions and a tagged enum, exported in the shapes this repo's modules
 * write them in, for `no-point-free` in `../plugin.test.ts` to read.
 */
import { Data, Schema, pipe } from "effect"

export const Shape = Schema.TaggedUnion({ Circle: { radius: Schema.Finite }, Square: { side: Schema.Finite } })

export type Step = Data.TaggedEnum<{
  Done: {}
  Failed: { readonly reason: string }
}>

export const Step = Data.taggedEnum<Step>()

const Started = Schema.TaggedStruct("Started", { at: Schema.Finite })
const Progress = Schema.TaggedStruct("Progress", { value: Schema.Finite, max: Schema.Finite })
const Finished = Schema.TaggedStruct("Finished", { at: Schema.Finite })

// A pipe short enough for one line.
export const Short = Schema.Union([Started, Finished]).pipe(Schema.toTaggedUnion("_tag"))

// Longer pipes, whose steps oxfmt writes on lines of their own.
export const RunEvent = Schema.Union([Started, Progress, Finished, Schema.TaggedStruct("Failed", {})]).pipe(
  Schema.toTaggedUnion("_tag")
)

export const Annotated = Schema.Union([Started, Progress, Finished]).pipe(
  Schema.annotate({ title: "A run's events, annotated" }),
  Schema.toTaggedUnion("_tag")
)

// A pipe called as a function.
export const Piped = pipe(Schema.Union([Started, Finished]), Schema.toTaggedUnion("_tag"))

// A regex literal that holds a backtick, which must not reach the statements after it.
const backtick = /`/u

export const hasBacktick = (text: string): boolean => backtick.test(text)

export const Commented = Schema.Union([Started, Finished]).pipe(Schema.toTaggedUnion("_tag")) // read as `Commented`
