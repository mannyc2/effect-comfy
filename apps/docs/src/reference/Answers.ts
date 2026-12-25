/** The exports that are what was asked for: what each is in a sentence, and its type. */
import { Array, Option, Record } from "effect"
import type { Html } from "effect/ui/html"
import type { Token } from "../data/Doc.ts"
import { Button } from "../ui/Button.ts"
import { CodeToken } from "../ui/Code.ts"
import { answersTo, type Asked, relations } from "./asked.ts"
import type { Kind, Listed, Listing } from "./Data.ts"
import { Says } from "./Name.ts"

/** As many as someone looks through before they would rather ask for less. */
const most = 60

const kinds: Readonly<Record<Kind, string>> = {
  service: "A service",
  layer: "A layer",
  procedure: "A procedure",
  group: "A group of procedures",
  middleware: "A middleware",
  reference: "A reference",
  function: "A function",
  effect: "An effect",
  error: "An error",
  model: "A model",
  type: "A type",
  constant: "A constant"
}

const Row = <M>(h: Html.H<M>, each: Listed, isAsked: (token: Token) => boolean) => {
  const { from, kind, name, says, to, type } = each
  return h.li
    .key(to)
    .class("found")
    .children(
      h.div.class("found-words").children(
        h.a
          .class("found-name", kind === "error" && "e")
          .attr("href", to)
          .children(name),
        h.p.children(Says(h, says))
      ),
      h.div
        .class("found-type")
        .children(
          type === undefined
            ? h.span.children(kinds[kind])
            : h.code
                .class("type-line")
                .children(
                  Array.map(type, (token) =>
                    isAsked(token) ? h.mark.children(CodeToken(h, token)) : CodeToken(h, token)
                  )
                ),
          h.span.class("found-from").children(from)
        )
    )
}

export const Answers = <M>(
  h: Html.H<M>,
  options: {
    readonly listing: Listing
    readonly asked: Asked
    readonly isLong: boolean
    readonly onAll: M
    readonly onReset: M
  }
) => {
  const { asked, isLong, listing, onAll, onReset } = options
  const all = answersTo(listing, asked)
  const names = Array.flatMap(relations, (relation) => Option.toArray(Option.fromUndefinedOr(asked[relation])))
  const isAsked = ({ to }: Token): boolean =>
    to !== undefined && Option.exists(Record.get(listing.names, to), (name) => Array.contains(names, name))
  return h.section
    .class("answers")
    .attr("aria-label", "What was found")
    .children(
      h.div
        .class("answers-head")
        .children(
          h.p
            .attr("aria-live", "polite")
            .children(
              all.length === 0 ? "Nothing is all of that." : all.length === 1 ? "One export" : `${all.length} exports`
            ),
          Button(h, { look: "quiet", small: true, onPress: onReset }).children("Start over")
        ),
      h.ul.children(Array.map(isLong ? all : all.slice(0, most), (each) => Row(h, each, (to) => isAsked(to)))),
      !isLong &&
        all.length > most &&
        Button(h, { look: "outline", onPress: onAll }).children(`Show the other ${all.length - most}`)
    )
}
