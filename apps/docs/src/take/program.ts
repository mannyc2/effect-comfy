/**
 * A page's TypeScript of a workflow, read back as statements, so that they can
 * be changed and written again. It is code of one kind: a line for each node,
 * whose arguments are names, values, lists and objects.
 */
import { Array, Data, Option, Result, Schema, String } from "effect"
import type { LinkedCode, Token } from "../data/Doc.ts"
import { lineAt } from "../engine/tokens.ts"
import { textIn } from "./text.ts"

/** What the page knows of a name or a value: its input, and the type of what it holds. */
export type About = Pick<Token, "input" | "output" | "wire">

/** What a line of the code writes. */
export type Layout = Data.TaggedEnum<{
  /** Something that is never broken over lines. */
  Atom: {
    readonly text: string
    readonly kind: "text" | "number" | "boolean" | "name"
    readonly about: About
  }
  List: { readonly items: ReadonlyArray<Layout> }
  Entries: { readonly entries: ReadonlyArray<Entry> }
}>
export const Layout = Data.taggedEnum<Layout>()
export type Atom = Data.TaggedEnum.Value<Layout, "Atom">

export interface Entry {
  readonly name: string
  /** The input that it is, if it is one of the node's own. */
  readonly input: string | undefined
  readonly value: Layout
}

export interface Statement {
  readonly node: string
  /** Why its inputs are not checked, as lines of a comment. */
  readonly comment: ReadonlyArray<string>
  /** The names of its outputs, or one for the node. */
  readonly names: ReadonlyArray<Atom>
  readonly isPicked: boolean
  /** Its class is one of `nodes.ts`, which checks its inputs. */
  readonly isChecked: boolean
  /** `Nodes.KSampler`, or `Graph.unchecked`. */
  readonly object: string
  readonly member: string
  /** The class of a call that is not checked, as a string. */
  readonly className: Option.Option<Atom>
  readonly inputs: ReadonlyArray<Entry>
  readonly title: Option.Option<Atom>
}

export interface Program {
  readonly statements: ReadonlyArray<Statement>
  /** The nodes that `Graph.compile` is given. */
  readonly ends: ReadonlyArray<string>
}

/** The code is not of the kind that the page writes. */
export class Unreadable extends Schema.TaggedError<Unreadable, { readonly brand: unique symbol }>()("Unreadable", {
  at: Schema.Int
}) {}

interface Lexeme {
  readonly text: string
  readonly start: number
  readonly kind: "comment" | "text" | "number" | "word" | "mark"
}

const grammar =
  /(?<comment>\/\/[^\n]*)|(?<text>"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(?<number>-?\d[\w.]*(?:[+-]\d+)?)|(?<word>[\p{L}_$][\p{ID_Continue}$]*)|(?<mark>[^\s])/gu
const kinds = ["comment", "text", "number", "word", "mark"] as const

const lexemesOf = (source: string): ReadonlyArray<Lexeme> =>
  Array.map(Array.fromIterable(String.matchAll(source, grammar)), ({ 0: text, groups = {}, index = 0 }) => ({
    text,
    start: index,
    kind: Option.getOrElse(
      Array.findFirst(kinds, (kind) => groups[kind] !== undefined),
      () => "mark" as const
    )
  }))

/** What the page knows of each place in its code. */
const aboutIn = ({ lines }: LinkedCode): ReadonlyMap<number, About> => {
  const found = new Map<number, About>()
  let at = 0
  for (const line of lines) {
    for (const { input, output, text, wire } of line) {
      if (input !== undefined || output !== undefined || wire !== undefined) {
        found.set(at, {
          ...(input !== undefined && { input }),
          ...(output !== undefined && { output }),
          ...(wire !== undefined && { wire })
        })
      }
      at += text.length
    }
    at += 1
  }
  return found
}

const isTrueOrFalse = (text: string) => text === "true" || text === "false"

/** Reads the page's code. */
export const read = (code: LinkedCode): Result.Result<Program, Unreadable> => {
  const lexemes = lexemesOf(code.source)
  const about = aboutIn(code)
  let at = 0

  const isNext = (text: string) => lexemes[at]?.text === text && lexemes[at]?.kind !== "text"
  const taken = (kind?: Lexeme["kind"]): Result.Result<Lexeme, Unreadable> => {
    const found = lexemes[at]
    if (found === undefined || (kind !== undefined && found.kind !== kind)) {
      return Result.fail(new Unreadable({ at: found?.start ?? code.source.length }))
    }
    at += 1
    return Result.succeed(found)
  }
  const skipped = (...texts: ReadonlyArray<string>) =>
    Result.gen(function* () {
      for (const text of texts) {
        if (!isNext(text)) {
          return yield* Result.fail(new Unreadable({ at: lexemes[at]?.start ?? code.source.length }))
        }
        at += 1
      }
    })
  const isPast = (text: string) => {
    const isThere = isNext(text)
    at += isThere ? 1 : 0
    return isThere
  }

  const atom = ({ start, text }: Lexeme, kind: Atom["kind"]): Atom =>
    Layout.Atom({ text, kind, about: about.get(start) ?? {} })

  /** `loader.VAE`, or `loader["a b"]`. */
  const member = () =>
    Result.gen(function* () {
      let path = ""
      while (isNext(".") || isNext("[")) {
        if (isPast(".")) {
          path += `.${(yield* taken("word")).text}`
        } else {
          yield* skipped("[")
          path += `[${(yield* taken("text")).text}]`
          yield* skipped("]")
        }
      }
      return path
    })

  /** All up to a bracket, with a comma between two. */
  const many = <A>(close: string, one: () => Result.Result<A, Unreadable>) =>
    Result.gen(function* () {
      const found: Array<A> = []
      while (!isPast(close)) {
        found.push(yield* one())
        if (!isNext(close)) {
          yield* skipped(",")
        }
      }
      return found
    })

  const entry = (): Result.Result<Entry, Unreadable> =>
    Result.gen(function* () {
      const isComputed = isPast("[")
      const key = yield* taken()
      if (isComputed) {
        yield* skipped("]")
      }
      const input = about.get(key.start)?.input
      if (!isPast(":")) {
        return { name: key.text, input, value: atom(key, "name") }
      }
      return { name: key.kind === "text" ? textIn(key.text) : key.text, input, value: yield* value() }
    })

  const value = (): Result.Result<Layout, Unreadable> =>
    Result.gen(function* () {
      if (isPast("[")) {
        return Layout.List({ items: yield* many("]", value) })
      }
      if (isPast("{")) {
        return Layout.Entries({ entries: yield* many("}", entry) })
      }
      const found = yield* taken()
      if (found.kind === "text" || found.kind === "number") {
        return atom(found, found.kind)
      }
      if (found.kind !== "word") {
        return yield* Result.fail(new Unreadable({ at: found.start }))
      }
      if (isTrueOrFalse(found.text)) {
        return atom(found, "boolean")
      }
      const path = yield* member()
      // An output of a class that is not known has only a number: `node.output(0)`.
      const call = isPast("(") ? `(${(yield* taken("number")).text})` : ""
      yield* call === "" ? skipped() : skipped(")")
      return atom({ ...found, text: `${found.text}${path}${call}` }, "name")
    })

  const lineOf = lineAt(code.source)
  const nodeAt = (offset: number) => {
    const line = lineOf(offset)
    return Array.findFirst(code.statements, ({ from, to }) => from <= line && line <= to)
  }

  const statement = (comment: ReadonlyArray<string>) =>
    Result.gen(function* () {
      const { start } = yield* taken("word")
      const isPicked = isPast("[")
      const names = isPicked
        ? yield* many("]", () => Result.map(taken("word"), (name) => atom(name, "name")))
        : [atom(yield* taken("word"), "name")]
      yield* skipped("=")
      const object = (yield* taken("word")).text
      const reach = yield* member()
      yield* skipped("(")
      const given = yield* many(")", value)
      const isChecked = object === "Nodes"
      const [className, inputs, title] = isChecked ? [undefined, ...given] : given
      const node = yield* Result.fromOption(nodeAt(start), () => new Unreadable({ at: start }))
      return {
        node: node.node,
        comment,
        names,
        isPicked,
        isChecked,
        object,
        member: reach,
        className: Option.filter(Option.fromUndefinedOr(className), Layout.$is("Atom")),
        inputs: inputs !== undefined && Layout.$is("Entries")(inputs) ? inputs.entries : [],
        title: Option.filter(Option.fromUndefinedOr(title), Layout.$is("Atom"))
      }
    })

  return Result.gen(function* () {
    // The imports, which every workflow's code begins with.
    while (lexemes[at] !== undefined && !isNext("const") && lexemes[at]?.kind !== "comment") {
      at += 1
    }
    const statements: Array<Statement> = []
    while (!isNext("export")) {
      const comment: Array<string> = []
      while (lexemes[at]?.kind === "comment") {
        comment.push((yield* taken("comment")).text)
      }
      statements.push(yield* statement(comment))
    }
    while (!isPast("compile")) {
      yield* taken()
    }
    yield* skipped("(")
    const compiled = yield* value()
    return {
      statements,
      ends: Layout.$is("Entries")(compiled) ? Array.map(compiled.entries, ({ name }) => name) : []
    }
  })
}
