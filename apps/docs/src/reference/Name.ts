/** Names, types and sentences of the reference among words. */
import { Array, Option, Record, String } from "effect"
import type { Html } from "effect/ui/html"
import type { Line } from "../data/Doc.ts"
import { CodeToken } from "../ui/Code.ts"
import type { Known, Sentence } from "./Data.ts"

/** What the names on a page are, by where they lead. */
export type KnownNames = Readonly<Record<string, Known>>

export const knownAt = (names: KnownNames, to: string): Known =>
  Option.getOrElse(Record.get(names, to), () => ({ name: String.replace(to, /^.*#/, ""), from: "", says: [] }))

/** A name that leads to what it names. */
export const NameLink = <M>(h: Html.H<M>, { name, to }: { readonly name: string; readonly to: string }) =>
  h.a.class("name").attr("href", to).children(name)

/** A type on one line, among words. */
export const TypeLine = <M>(h: Html.H<M>, line: Line) =>
  h.code.class("type-line").children(Array.map(line, (token) => CodeToken(h, token)))

export const Says = <M>(h: Html.H<M>, sentence: Sentence) =>
  Array.map(sentence, ({ code, text, to }) =>
    code === true ? h.code.children(to === undefined ? text : h.a.attr("href", to).children(text)) : text
  )
