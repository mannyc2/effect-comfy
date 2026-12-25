/** What a node is, in words and code: what it is for, how a program makes it, and what goes into it. */
import { Array, Option, Predicate, String } from "effect"
import type { Html } from "effect/ui/html"
import type { Line } from "../../data/Doc.ts"
import { CodeToken, lineOf } from "../../ui/Code.ts"
import type { Field, NodeCard, Socket } from "./Data.ts"
import { Ribbon } from "./Ribbon.ts"

const times = (count: number, of: string): string => (count === 1 ? `one ${of}` : `${count} ${of}s`)

/** What needs a paid service isn't on this site, so that says nothing of who uses such a node. */
const usage = ({ all, flows, isPaid, nodes }: NodeCard): string =>
  isPaid === true
    ? "It runs on a paid service."
    : flows === 0
      ? `None of the ${all} workflows on this site uses it.`
      : `${flows} of the ${all} workflows on this site ${flows === 1 ? "uses" : "use"} it${nodes > flows ? `, in ${times(nodes, "place")}` : ""}.`

const number = (value: number): string =>
  Math.abs(value) >= 1e15 ? String.replace(value.toExponential(1), "e+", "e") : `${value}`

/** What an input can be, in a few words. */
const rangeOf = ({ choices, max, min, type, usual }: Field): string => {
  const usually =
    usual === undefined || usual === "" || (Predicate.isString(usual) && usual.length > 24)
      ? ""
      : `, ${Predicate.isNumber(usual) ? number(usual) : usual} unless you say`
  if (choices !== undefined && choices.length > 0) {
    return `${choices.length === 1 ? "one choice" : `${choices.length} choices`}${usually}`
  }
  if (Predicate.isNumber(min) && Predicate.isNumber(max)) {
    return `${max > Number.MAX_SAFE_INTEGER ? `${number(min)} or more` : `${number(min)} to ${number(max)}`}${usually}`
  }
  return type === "BOOLEAN"
    ? `yes or no${usually}`
    : type === "STRING"
      ? "text"
      : type === "COMBO"
        ? "one of the server’s files"
        : String.toLowerCase(type)
}

/** The line that an input is written on, for the cable that goes from there to its socket. */
const inputOn = (line: Line): string | undefined =>
  Array.findFirst(line, ({ input }) => input !== undefined).pipe(
    Option.flatMapNullishOr(({ input }) => input),
    Option.getOrUndefined
  )

export interface Handlers<M> {
  /** Someone points at an input, at a place of the sheet that a cable can start from. */
  readonly onPoint: (key: string, from: string) => M
  readonly onLeave: M
}

/** Where a cable leaves the sheet. */
const Start = <M>(h: Html.H<M>, name: string) =>
  h.span.key("start").class("about-start").attrs({ "data-cable": name, "aria-hidden": "true" })

const Statement = <M>(h: Html.H<M>, lines: ReadonlyArray<Line>, { onLeave, onPoint }: Handlers<M>) =>
  h.pre.class("code about-code").children(
    h.code.children(
      Array.flatMap(lines, (line, index) => {
        const input = inputOn(line)
        const from = `code/${index}`
        const row = lineOf(h, line)
          .key(`${index}`)
          .children(
            Array.map(line, (token) => CodeToken(h, token)),
            input !== undefined && Start(h, from)
          )
        return [
          input === undefined ? row : row.on("pointerenter", onPoint(input, from)).on("pointerleave", onLeave),
          "\n"
        ]
      })
    )
  )

const Taken = <M>(h: Html.H<M>, { isRequired, key, text, type }: Socket, { onLeave, onPoint }: Handlers<M>) =>
  h.li
    .key(key)
    .class("taken is-wire")
    .attr("data-wire", type)
    .on("pointerenter", onPoint(key, `row/${key}`))
    .on("pointerleave", onLeave)
    .children(
      Start(h, `row/${key}`),
      h.p
        .class("taken-name")
        .children(
          h.span.class("taken-dot").attr("aria-hidden", "true"),
          h.code.children(key),
          h.span
            .class("taken-kind")
            .children(`${type === "*" ? "anything" : type}${isRequired === true ? "" : ", if you like"}`)
        ),
      text !== undefined && h.p.class("taken-text").children(text)
    )

/** Of a seed, everyone has another one, which says nothing. */
const isTelling = ({ set, values }: Field): boolean => {
  const shown = Array.reduce(values, 0, (sum, { count }) => sum + count)
  return set > 0 && (shown > set * 0.6 || (values[0]?.count ?? 0) > set * 0.2)
}

const Set = <M>(h: Html.H<M>, field: Field, { onLeave, onPoint }: Handlers<M>) =>
  h.li
    .key(field.key)
    .class("taken", field.text === undefined && !isTelling(field) && field.wired === 0 && "is-short")
    .on("pointerenter", onPoint(field.key, `row/${field.key}`))
    .on("pointerleave", onLeave)
    .children(
      Start(h, `row/${field.key}`),
      h.p.class("taken-name").children(h.code.children(field.key), h.span.class("taken-kind").children(rangeOf(field))),
      field.text !== undefined && h.p.class("taken-text").children(field.text),
      isTelling(field) && Ribbon(h, field),
      field.wired > 0 &&
        h.p.class("taken-text").children(`A wire sets it ${field.wired === 1 ? "once" : `${field.wired} times`}.`)
    )

export const About = <M>(
  h: Html.H<M>,
  options: {
    readonly card: NodeCard
    readonly handlers: Handlers<M>
  }
) => {
  const { card, handlers } = options
  const { category, code, fields, inputs, name, text, title } = card
  return h.div
    .key(name)
    .class("about")
    .children(
      h.h1.children(title),
      h.p.class("about-name").children(h.code.children(name), category !== "" && ` in ${category}`),
      text !== undefined && h.p.class("about-text").children(text),
      h.p.class("about-usage").children(usage(card)),
      code.length > 0 && Statement(h, code, handlers),
      inputs.length + fields.length > 0 &&
        h.ul
          .class("takes")
          .attr("aria-label", "What it takes")
          .children(
            Array.map(inputs, (socket) => Taken(h, socket, handlers)),
            Array.map(fields, (field) => Set(h, field, handlers))
          )
    )
}
