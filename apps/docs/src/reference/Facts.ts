/** What an effect, a stream or a layer gives, how it can fail and what it needs, in words. */
import { Array, Predicate } from "effect"
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import type { Line } from "../data/Doc.ts"
import { Channels, type Names } from "./Data.ts"
import { knownAt, type KnownNames, NameLink, Says, TypeLine } from "./Name.ts"
import { NameList } from "./NameList.ts"

/** A term with what belongs to it. */
export const Fact = <M>(h: Html.H<M>, term: string, what: View.Content<M> | string) =>
  h.div.class("fact").key(term).children(h.dt(term), h.dd.children(what))

const isEmpty = ({ names, open }: Names) => names.length === 0 && !open

const Failure = <M>(h: Html.H<M>, names: KnownNames, to: string) => {
  const { name, reasons = [], says } = knownAt(names, to)
  return h.li
    .key(to)
    .class("failure")
    .children(
      h.code.children(NameLink(h, { name, to })),
      " ",
      h.span.class("fact-says").children(Says(h, says)),
      reasons.length > 0 &&
        h.span.class("fact-says").children(" Its reason is ", NameList(h, { names: reasons, most: 4 }), ".")
    )
}

const Need = <M>(h: Html.H<M>, names: KnownNames, to: string) => {
  const { name, provided = [], says } = knownAt(names, to)
  return h.li
    .key(to)
    .class("need")
    .children(
      h.code.children(NameLink(h, { name, to })),
      " ",
      h.span.class("fact-says").children(Says(h, says)),
      provided.length > 0 &&
        h.div.class("need-from").children("Provided by ", NameList(h, { names: provided, most: 3 }))
    )
}

const Service = <M>(h: Html.H<M>, names: KnownNames, to: string) => {
  const { name, says } = knownAt(names, to)
  return h.li
    .key(to)
    .children(h.code.children(NameLink(h, { name, to })), " ", h.span.class("fact-says").children(Says(h, says)))
}

const isNothing = (type: Line) => type.length === 1 && type[0]?.text === "void"

const Given = <M>(h: Html.H<M>, channels: Channels, names: KnownNames) =>
  Channels.match(channels, {
    Effect: ({ gives }) => Fact(h, "Gives", isNothing(gives) ? "Nothing, when it is done." : TypeLine(h, gives)),
    Stream: ({ gives }) => Fact(h, "Streams", TypeLine(h, gives)),
    Result: ({ gives }) => Fact(h, "Gives", TypeLine(h, gives)),
    Layer: ({ gives }) =>
      Fact(
        h,
        "Provides",
        gives.names.length === 0
          ? "No service. It works for as long as it is provided."
          : h.ul.children(Array.map(gives.names, (to) => Service(h, names, to)))
      )
  })

const Failures = <M>(h: Html.H<M>, fails: Names, names: KnownNames) =>
  isEmpty(fails)
    ? Fact(h, "Fails", "Never.")
    : Fact(
        h,
        "Can fail with",
        h.ul.children(
          Array.map(fails.names, (to) => Failure(h, names, to)),
          fails.open && h.li.key("open").class("fact-says").children("The errors of what you pass.")
        )
      )

const Needed = <M>(h: Html.H<M>, needs: Names, names: KnownNames) =>
  isEmpty(needs)
    ? Fact(h, "Needs", "Nothing else.")
    : Fact(
        h,
        "Needs",
        h.ul.children(
          Array.map(needs.names, (to) => Need(h, names, to)),
          needs.open && h.li.key("open").class("fact-says").children("The services of what you pass.")
        )
      )

export const Facts = <M>(
  h: Html.H<M>,
  { channels, names }: { readonly channels: Channels; readonly names: KnownNames }
) => {
  const { fails, needs } = channels
  return [
    Given(h, channels, names),
    ...(Predicate.isTagged(channels, "Result")
      ? // It is there at once, so there is nothing that it could need.
        [Failures(h, fails, names)]
      : isEmpty(fails) && isEmpty(needs)
        ? [Fact(h, "Fails", "Never, and it needs nothing else.")]
        : [Failures(h, fails, names), Needed(h, needs, names)])
  ]
}
