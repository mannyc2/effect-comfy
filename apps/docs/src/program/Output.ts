/** What a program did while it ran, as a page shows it. */
import { Schema } from "effect"
import { Code, Level, Statement } from "../data/Doc.ts"

const at = { /** In milliseconds since it started. */ at: Schema.Finite }
/** The line of the shown code that did it, from 0, unless that is one that isn't shown. */
const line = Schema.optional(Schema.Int)

/** What a program asks of a ComfyUI, with the prompts that it is about. */
export const Ask = Schema.TaggedUnion({
  /** What runs and what waits. */
  Look: {},
  /** Whether it has done with this one. */
  Find: { prompt: Schema.String },
  Run: { prompt: Schema.String },
  /** To take these out of the queue. */
  Cancel: { prompts: Schema.Array(Schema.String) },
  Stop: { prompt: Schema.String },
  /** To keep a file that it sends. */
  Keep: {}
})
export type Ask = typeof Ask.Type

export const Reply = Schema.TaggedUnion({
  Queue: { running: Schema.Array(Schema.String), waiting: Schema.Array(Schema.String) },
  /** Whether it knows the one that it was asked for. */
  Found: { isThere: Schema.Boolean },
  Done: {},
  Refused: {}
})
export type Reply = typeof Reply.Type

const isLost = Schema.optional(Schema.Literal(true))

/** An element of a web page, as someone sees it who looks at the page. */
export const Seen = Schema.TaggedUnion({
  Field: { value: Schema.String },
  Button: { text: Schema.String, isOff: Schema.optional(Schema.Literal(true)) },
  /** From 0 to 1, or nothing before it says how far it is. */
  Bar: { value: Schema.optional(Schema.Finite) },
  Words: { text: Schema.String },
  Picture: { href: Schema.optional(Schema.String), isBroken: Schema.optional(Schema.Literal(true)) }
})
export type Seen = typeof Seen.Type

export const Output = Schema.TaggedUnion({
  Began: at,
  /** Its web page looks like this from now on. */
  Shown: { ...at, page: Schema.Array(Seen) },
  Printed: {
    ...at,
    line,
    text: Schema.String,
    isError: Schema.optional(Schema.Literal(true)),
    /** The program that calls this one printed it. */
    isCaller: Schema.optional(Schema.Literal(true))
  },
  /** It wrote a file: one with a picture in it has an address to show it by. */
  Saved: {
    ...at,
    line,
    path: Schema.String,
    href: Schema.optional(Schema.String),
    text: Schema.optional(Schema.String)
  },
  /** A ComfyUI took a prompt, and answers with this picture. The nodes that it kept don't run again. */
  Took: {
    ...at,
    server: Schema.String,
    prompt: Schema.String,
    picture: Schema.String,
    kept: Schema.Array(Schema.String)
  },
  /** It went on to this node, or has done with the prompt if there is none. */
  Worked: {
    ...at,
    server: Schema.String,
    prompt: Schema.String,
    node: Schema.optional(Schema.Struct({ id: Schema.String, name: Schema.String, type: Schema.String })),
    /** The program doesn't hear of it, since the way to it is cut. */
    isLost
  },
  /** The node that it is at did one more of its steps. */
  Stepped: { ...at, prompt: Schema.String, step: Schema.Int, steps: Schema.Int, isLost },
  /** It has a prompt in its queue, which is going to be this picture. */
  Queued: { ...at, server: Schema.String, prompt: Schema.String, picture: Schema.String },
  /** The program asked something. The number tells this call from others at the same time. */
  Asked: { ...at, call: Schema.Int, ask: Ask },
  Answered: { ...at, call: Schema.Int, reply: Reply },
  /** What it asked didn't get there, or the answer didn't come back. */
  Unanswered: { ...at, call: Schema.Int },
  /** It tried to connect, and there was nobody. */
  Knocked: at,
  /** Its machine can't be reached from now on. If it restarts, all that waited in it is gone, and so is its history. */
  Cut: { ...at, server: Schema.String, restarts: Schema.optional(Schema.Literal(true)) },
  Joined: { ...at, server: Schema.String },
  /** Someone stopped the program, or something killed it, and later it is started again. */
  Stopped: { ...at, by: Schema.Literals(["ctrl-c", "kill"]) },
  Started: at,
  Ended: {
    ...at,
    /** Left out when it got to its end. */
    how: Schema.optional(Schema.Literals(["failed", "stopped"]))
  }
})
export type Output = typeof Output.Type

/** A value in the shown code that a reader can put another in the place of. */
export const Setting = Schema.Struct({
  line: Schema.Int,
  column: Schema.Int,
  value: Schema.Union([Schema.String, Schema.Finite])
})
export type Setting = typeof Setting.Type

/** What a program's page can show beside it. */
export const Beside = Schema.TaggedUnion({
  /** A file that it imports from or reads, or a program that runs while it does, such as the host that it calls. */
  Code: { name: Schema.String, code: Code, isRunning: Schema.optional(Schema.Literal(true)) },
  Picture: { name: Schema.String, href: Schema.String }
})
export type Beside = typeof Beside.Type

/** The workflow of a program as ComfyUI's editor draws it. */
export const Graph = Schema.Struct({
  level: Level,
  /** The lines that make a node, or that say something of it. One can be inside another. */
  lines: Schema.Array(Statement)
})
export type Graph = typeof Graph.Type

/** A file of TypeScript that runs, and what it did when the site was built. */
export const Program = Schema.Struct({
  /** Its path under `samples/programs`, without the extension. */
  id: Schema.String,
  /** What to call the file. */
  file: Schema.String,
  code: Code,
  outputs: Schema.Array(Output),
  settings: Schema.Array(Setting),
  /** The file of the program that calls it, whose output is what no line of this one printed. */
  caller: Schema.optional(Schema.String),
  /** There if its caller also starts it, so that nobody else has to. */
  isStarted: Schema.optional(Schema.Literal(true)),
  /** There if it is the script of a web page, or a page calls it: where that is, and what someone types into it. */
  page: Schema.optional(Schema.Struct({ address: Schema.String, words: Schema.String })),
  files: Schema.optional(Schema.Array(Beside)),
  /** The one of them that is open at first, in place of the program itself. */
  open: Schema.optional(Schema.String),
  graph: Schema.optional(Graph),
  /** There if it is to be seen what it and ComfyUI say to each other. */
  talk: Schema.optional(
    Schema.Struct({
      /** Whether it looks into the queue itself, and not the library for it. */
      looks: Schema.Boolean
    })
  )
})
export type Program = typeof Program.Type

/** The web page that a program is the script of, or that calls it, without the code. */
export const Page = Schema.Struct({
  /** The program's. */
  id: Schema.String,
  address: Schema.String,
  /** What was typed into it when the site was built. */
  words: Schema.String,
  /** What it looked like then, before anyone pressed a button and in the end. */
  before: Schema.Array(Seen),
  after: Schema.Array(Seen)
})
export type Page = typeof Page.Type
