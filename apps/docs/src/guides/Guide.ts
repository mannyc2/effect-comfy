/** What a guide's page is made of. `scripts/guides` writes it from `guides/*.md` and `samples/programs/guides`. */
import { Schema } from "effect"
import { Markdown } from "effect/ui/html"
import { Code, Line } from "../data/Doc.ts"
import { Program, Seen } from "../program/Output.ts"

/** The parts of the list of guides, in its order. */
export const Section = Schema.Literals([
  "Start here",
  "Workflows in your code",
  "Runs you can rely on",
  "When others depend on it"
])
export type Section = typeof Section.Type

/** What happens in a terminal, one after the other. */
export const Turn = Schema.TaggedUnion({
  /** A command, and what it printed when the site was built, if it was run then. */
  Asked: { line: Line, output: Schema.Array(Line) },
  /** A look into a file that the commands made. */
  Opened: { file: Schema.String, lines: Schema.Array(Line) }
})
export type Turn = typeof Turn.Type

/** A picture as it was at a moment, in milliseconds after the first one. */
export const Frame = Schema.Struct({ at: Schema.Finite, href: Schema.String })
export type Frame = typeof Frame.Type

/** What stands beside the words of a step. */
export const Exhibit = Schema.TaggedUnion({
  Program: {
    program: Program,
    /** Which line each is: the same line in two steps has the same number. */
    rows: Schema.Array(Schema.Int),
    /** The lines that the step before didn't have. */
    lit: Schema.Array(Schema.Int)
  },
  Terminal: { turns: Schema.Array(Turn) },
  /** Pieces of code on their own. */
  Samples: { samples: Schema.Array(Code) },
  /** What a program leaves behind, without its code. */
  Result: {
    command: Line,
    printed: Schema.Array(Schema.Struct({ text: Schema.String, isError: Schema.Boolean })),
    /** Each with what it was at first, if the program wrote it more than once. */
    pictures: Schema.Array(Schema.Struct({ name: Schema.String, frames: Schema.NonEmptyArray(Frame) }))
  },
  /** How a web page looks in the end. */
  WebPage: { address: Schema.String, page: Schema.Array(Seen) }
})
export type Exhibit = typeof Exhibit.Type

/** Something that can go wrong, and what to do then. */
export const Trouble = Schema.Struct({ problem: Markdown.Document, words: Markdown.Document })
export type Trouble = typeof Trouble.Type

export const Step = Schema.Struct({
  /** Its place on the page. */
  id: Schema.String,
  title: Schema.String,
  words: Markdown.Document,
  /** Left out where nothing in the step is about that. */
  troubles: Schema.optional(Schema.Array(Trouble)),
  /** Left out where the step goes on with what the one before it showed. */
  exhibit: Schema.optional(Exhibit),
  /** Of each piece of code in the words, the lines of the program that it is in. */
  meant: Schema.Record(Schema.String, Schema.Array(Schema.Int))
})
export type Step = typeof Step.Type

/** A guide, as a list of them has it. */
export const Entry = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  section: Section,
  steps: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String }))
})
export type Entry = typeof Entry.Type

export const Guide = Schema.Struct({
  ...Entry.fields,
  intro: Markdown.Document,
  /** What stands beside the first words. */
  opening: Schema.optional(Exhibit),
  steps: Schema.Array(Step),
  /** The code blocks in the words, by their text. */
  code: Schema.Record(Schema.String, Code),
  /** Where to go from here. */
  next: Schema.Array(Schema.String)
})
export type Guide = typeof Guide.Type

export const Entries = Schema.Array(Entry)
