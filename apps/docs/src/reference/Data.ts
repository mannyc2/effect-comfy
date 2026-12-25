/**
 * The reference: every export of the library as the TypeScript compiler reads
 * it. The build writes a file for each module, and a few about all of them.
 */
import { Schema } from "effect"
import { Scene } from "effect-diagram"
import { Markdown } from "effect/ui/html"
import { Code, Line } from "../data/Doc.ts"

/** Where a name leads: an address on this site, or in Effect's documentation. */
export const To = Schema.String

/** What an export is, by what you do with it. */
export const Kind = Schema.Literals([
  "service",
  "layer",
  "procedure",
  "group",
  "middleware",
  "reference",
  "function",
  "effect",
  "error",
  "model",
  "type",
  "constant"
])
export type Kind = typeof Kind.Type

/** A sentence with names in it. */
export const Sentence = Schema.Array(
  Schema.Struct({ text: Schema.String, code: Schema.optionalKey(Schema.Literal(true)), to: Schema.optionalKey(To) })
)
export type Sentence = typeof Sentence.Type

/** A name by itself: how others call it, and where it is. */
export const Named = Schema.Struct({ name: Schema.String, to: To })
export type Named = typeof Named.Type

/** What a page says of a name that it uses, when you point at it. */
export const Known = Schema.Struct({
  /** As others write it: `ComfyClient`, `ComfyClient.layer`, `Stream`. */
  name: Schema.String,
  /** The entry point it is imported from. */
  from: Schema.String,
  kind: Schema.optionalKey(Kind),
  says: Sentence,
  shape: Schema.optionalKey(Code),
  /** For a service, the layers that provide it. */
  provided: Schema.optionalKey(Schema.Array(Named)),
  /** For an error that wraps others, those. */
  reasons: Schema.optionalKey(Schema.Array(Named))
})
export type Known = typeof Known.Type

/** The errors or the services of a type. `open` when what the caller passes can add more. */
export const Names = Schema.Struct({ names: Schema.Array(To), open: Schema.Boolean })
export type Names = typeof Names.Type

/** The types of an `Effect`, a `Stream`, a `Layer`, or a `Result`, which needs nothing. */
export const Channels = Schema.TaggedUnion({
  Effect: { gives: Line, fails: Names, needs: Names },
  Stream: { gives: Line, fails: Names, needs: Names },
  Result: { gives: Line, fails: Names, needs: Names },
  Layer: { gives: Names, fails: Names, needs: Names }
})
export type Channels = typeof Channels.Type

/** A member of an object: an option, a field of a model, a method of a service. */
export const Field = Schema.Struct({
  name: Schema.String,
  optional: Schema.Boolean,
  type: Line,
  /** What a method's result can do. */
  channels: Schema.optionalKey(Channels),
  docs: Schema.optionalKey(Markdown.Document),
  /** What a value has to be besides its type, such as "a value between 1 and 3". */
  checks: Schema.optionalKey(Schema.Array(Schema.String)),
  since: Schema.optionalKey(Schema.String)
})
export type Field = typeof Field.Type

/** Members under a heading: an argument with its options, a case of a union. */
export const Fields = Schema.Struct({
  /** The argument's or the case's name. None for the members of the export itself. */
  name: Schema.optionalKey(Schema.String),
  type: Schema.optionalKey(Line),
  optional: Schema.optionalKey(Schema.Literal(true)),
  docs: Schema.optionalKey(Markdown.Document),
  fields: Schema.Array(Field)
})
export type Fields = typeof Fields.Type

export const Example = Schema.Struct({ title: Schema.String, code: Code })
export type Example = typeof Example.Type

/** The exports that have to do with one, by what their types say. */
export const Users = Schema.Struct({
  gives: Schema.Array(Named),
  takes: Schema.Array(Named),
  fails: Schema.Array(Named),
  needs: Schema.Array(Named),
  /** A field of theirs is one. */
  holds: Schema.Array(Named)
})
export type Users = typeof Users.Type

/** The same call from TypeScript, a terminal and an agent, and what a ComfyUI answers. */
export const Call = Schema.Struct({
  code: Code,
  command: Schema.optionalKey(Code),
  tool: Schema.optionalKey(Code),
  answer: Schema.optionalKey(Code),
  /** What the command prints. */
  printed: Schema.optionalKey(Code),
  /** It changes nothing on the server. */
  reads: Schema.Boolean,
  /** It can remove what can't be brought back. */
  destroys: Schema.Boolean
})
export type Call = typeof Call.Type

export const Source = Schema.Struct({ file: Schema.String, from: Schema.Int, to: Schema.Int })
export type Source = typeof Source.Type

export const Export = Schema.Struct({
  name: Schema.String,
  kind: Kind,
  /** The heading it is under. */
  group: Schema.String,
  since: Schema.String,
  /** No version that is out has it. */
  isNext: Schema.optionalKey(Schema.Literal(true)),
  source: Source,
  docs: Markdown.Document,
  examples: Schema.Array(Example),
  /** Its declaration. */
  shape: Schema.optionalKey(Code),
  channels: Schema.optionalKey(Channels),
  /** What a function gives that gives none of those. */
  returns: Schema.optionalKey(Line),
  /** What it takes: its arguments, a procedure's payload. */
  takes: Schema.Array(Fields),
  /** What is in it. */
  has: Schema.Array(Fields),
  /** For a group of procedures, or a union of errors: what is in it, by subject. */
  lists: Schema.Array(Schema.Struct({ name: Schema.optionalKey(Schema.String), items: Schema.Array(To) })),
  call: Schema.optionalKey(Call),
  /** How to answer each of its errors. */
  handling: Schema.optionalKey(Code),
  /** For a layer or a service, where it is put together with all that it needs, and for a layer the code. */
  together: Schema.optionalKey(Schema.Struct({ href: Schema.String, code: Schema.optionalKey(Code) })),
  users: Users
})
export type Export = typeof Export.Type

/** The names of all modules by their entry point, in their order. */
export const Around = Schema.Array(
  Schema.Struct({ id: Schema.String, from: Schema.String, modules: Schema.Array(Schema.String) })
)
export type Around = typeof Around.Type

export const ModulePage = Schema.Struct({
  entry: Schema.String,
  name: Schema.String,
  /** What it is imported from. */
  from: Schema.String,
  since: Schema.String,
  source: Schema.String,
  says: Sentence,
  docs: Markdown.Document,
  examples: Schema.Array(Example),
  exports: Schema.Array(Export),
  /** The code inside its texts, by itself. */
  fences: Schema.Record(Schema.String, Code),
  /** What the errors and services on it are, by where they lead. */
  names: Schema.Record(To, Known),
  around: Around
})
export type ModulePage = typeof ModulePage.Type

/** An export among all of them, with what it is found by. */
export const Listed = Schema.Struct({
  to: To,
  /** How others call it. */
  name: Schema.String,
  kind: Kind,
  from: Schema.String,
  since: Schema.String,
  says: Sentence,
  /** For a function, a procedure or a layer, its type on one line. */
  type: Schema.optionalKey(Line),
  /** The names in its type, by what it does with them. */
  takes: Schema.Array(To),
  gives: Schema.Array(To),
  fails: Schema.Array(To),
  needs: Schema.Array(To)
})
export type Listed = typeof Listed.Type

export const Listing = Schema.Struct({
  exports: Schema.Array(Listed),
  /** What each of those names is called. No two are called the same. */
  names: Schema.Record(To, Schema.String)
})
export type Listing = typeof Listing.Type

/** Errors that ask the same of you. */
export const Mishap = Schema.Struct({
  title: Schema.String,
  errors: Schema.Array(
    Schema.Struct({
      ...Export.fields,
      to: To,
      from: Schema.String,
      /** Its name on this page, where another module has one of the same name. */
      id: Schema.String,
      /** Code that answers it, when an effect can fail with it. */
      catching: Schema.optionalKey(Code)
    })
  )
})
export type Mishap = typeof Mishap.Type

export const ErrorsData = Schema.Struct({
  /** All that can go wrong with one call, answered. */
  example: Schema.optionalKey(Example),
  mishaps: Schema.Array(Mishap),
  names: Schema.Record(To, Known),
  fences: Schema.Record(Schema.String, Code)
})
export type ErrorsData = typeof ErrorsData.Type

/** An argument or a flag of a command. */
export const Flag = Schema.Struct({
  /** As you type it: `--out`, `<workflow>`. */
  name: Schema.String,
  /** What comes after it. */
  takes: Schema.optionalKey(Schema.String),
  says: Sentence,
  /** All that it can be, where that is a few words. */
  choices: Schema.optionalKey(Schema.Array(Schema.String)),
  /** The command doesn't run without it. */
  required: Schema.Boolean
})
export type Flag = typeof Flag.Type

/** A file that a command wrote: text, or a picture at an address of the site. */
export const Written = Schema.TaggedUnion({
  Text: { code: Code },
  Picture: { src: Schema.String, width: Schema.Int, height: Schema.Int }
})
export type Written = typeof Written.Type

export const Command = Schema.Struct({
  /** Its place on the page. */
  id: Schema.String,
  /** What comes after `comfy`: `get-queue`, `backends drain-backend`. */
  name: Schema.String,
  docs: Markdown.Document,
  usage: Schema.String,
  /** The procedure that it calls. */
  calls: Schema.optionalKey(Named),
  flags: Schema.Array(Flag),
  example: Schema.optionalKey(Code),
  /** What that prints. */
  printed: Schema.optionalKey(Code),
  /** The files that it writes. */
  wrote: Schema.Array(Schema.Struct({ name: Schema.String, content: Written }))
})
export type Command = typeof Command.Type

export const CommandsData = Schema.Struct({
  says: Sentence,
  groups: Schema.Array(Schema.Struct({ title: Schema.String, commands: Schema.Array(Command) })),
  /** Flags that several commands take. */
  shared: Schema.Array(Schema.Struct({ title: Schema.String, flags: Schema.Array(Flag) })),
  /** What it reads from the environment. */
  variables: Schema.Array(Schema.Struct({ name: Schema.String, says: Sentence }))
})
export type CommandsData = typeof CommandsData.Type

/** What a program runs on. */
export const Platform = Schema.Literals(["node", "bun", "browser"])
export type Platform = typeof Platform.Type

/** A layer, and how to write it. */
export const Giver = Schema.Struct({
  to: To,
  /** How others call it. */
  name: Schema.String,
  from: Schema.String,
  says: Sentence,
  gives: Schema.Array(To),
  needs: Schema.Array(To),
  fails: Schema.Array(To),
  /** What goes between its brackets. One without this is a layer as it is. */
  args: Schema.optionalKey(Schema.String),
  /** Names in those that are imported too. */
  uses: Schema.optionalKey(Schema.Array(Schema.Struct({ name: Schema.String, from: Schema.String }))),
  /** What it runs on, where that isn't everything. */
  on: Schema.optionalKey(Schema.Array(Platform))
})
export type Giver = typeof Giver.Type

/** A service, and the layers that give it, the usual one first. */
export const Provided = Schema.Struct({
  to: To,
  name: Schema.String,
  from: Schema.String,
  says: Sentence,
  by: Schema.Array(Schema.String),
  /** One of the library's layers gives it. */
  isOwn: Schema.Boolean
})
export type Provided = typeof Provided.Type

/** A drawing in the form for a wide window, and in the one for a phone. */
export const Drawings = Schema.Struct({ wide: Scene.Schema, narrow: Scene.Schema })
export type Drawings = typeof Drawings.Type

export const LayersData = Schema.Struct({
  givers: Schema.Array(Giver),
  services: Schema.Array(Provided),
  /** Layers that give nothing, but do something once they are there. */
  doers: Schema.Array(Giver),
  names: Schema.Record(To, Known),
  /** The layers for what most programs need. */
  drawings: Drawings
})
export type LayersData = typeof LayersData.Type

/** What there is to say of names when you point at them, by where they lead. A module has a file of its own. */
export const Glossary = Schema.Record(To, Known)
export type Glossary = typeof Glossary.Type

/** The entry points and their modules. */
export const Index = Schema.Struct({
  version: Schema.String,
  /** The versions of ComfyUI that it is tested with, the oldest first. */
  comfys: Schema.Array(Schema.String),
  entries: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      from: Schema.String,
      says: Sentence,
      modules: Schema.Array(
        Schema.Struct({ name: Schema.String, says: Sentence, exports: Schema.Int, since: Schema.String })
      )
    })
  )
})
export type Index = typeof Index.Type
