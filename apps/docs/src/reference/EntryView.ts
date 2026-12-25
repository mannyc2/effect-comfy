/** One export: what it is and does in words, and beside them its declaration and code that uses it. */
import { Array, Predicate, String } from "effect"
import type { Html } from "effect/ui/html"
import { Fold } from "../ui/Fold.ts"
import { Icon } from "../ui/Icon.ts"
import { Sample } from "../ui/Sample.ts"
import { type Caller, CallView } from "./CallView.ts"
import type { Call, Export, Named } from "./Data.ts"
import { Fact, Facts } from "./Facts.ts"
import { FieldList, saysMore } from "./FieldList.ts"
import { knownAt, type KnownNames, NameLink, Says, TypeLine } from "./Name.ts"
import { NamesInRow } from "./NameList.ts"
import { sourceOf } from "./source.ts"
import { Text } from "./Text.ts"
import type { Code } from "../data/Doc.ts"
import { UsedBy } from "./UsedBy.ts"

interface Options<M> {
  readonly each: Export
  /** Its place on the page. */
  readonly id: string
  /** What the names in it are. */
  readonly names: KnownNames
  /** The code inside its texts. */
  readonly fences: Readonly<Record<string, Code>>
  /** For a service, the layers that give it. */
  readonly provided?: ReadonlyArray<Named> | undefined
  /** Its own page, where this is another one. */
  readonly home?: Named
  /** Code that answers it, for an error. */
  readonly catching?: Code
  /** Who makes the calls on the page, where there are any. */
  readonly calls?: { readonly caller: Caller; readonly onCaller: (caller: string) => M }
}

/** What a call does to the server besides answering, which its command and its tool warn of. */
const Changes = <M>(h: Html.H<M>, { command, destroys, reads }: Call) =>
  reads
    ? [Fact(h, "Changes", "Nothing on the server.")]
    : destroys
      ? [
          Fact(
            h,
            "Changes",
            h.span.children(
              "It can change or delete data on the server. An agent is told so",
              command !== undefined && String.includes(command.source, "--yes")
                ? [", and the command runs only with ", h.code("--yes"), "."]
                : "."
            )
          )
        ]
      : []

export const EntryView = <M>(h: Html.H<M>, options: Options<M>) => {
  const { calls, catching, each, fences, home, id, names, provided = [] } = options
  const {
    call,
    channels,
    docs,
    examples,
    handling,
    has,
    isNext,
    kind,
    lists,
    name,
    returns,
    shape,
    since,
    source,
    takes,
    together,
    users
  } = each
  const taken = Array.filter(takes, (group) => saysMore(group))
  const members = Array.filter(has, (group) => saysMore(group))

  const facts = [
    ...(taken.length > 0
      ? [Fact(h, "Takes", h.div.children(Array.map(taken, (group) => FieldList(h, group, names))))]
      : []),
    ...(channels === undefined ? [] : Facts(h, { channels, names })),
    ...(returns === undefined ? [] : [Fact(h, "Gives", TypeLine(h, returns))]),
    ...(call === undefined ? [] : Changes(h, call)),
    ...(provided.length > 0
      ? [
          Fact(
            h,
            "Provided by",
            h.div.children(
              NamesInRow(h, { names: provided, most: 8 }),
              together !== undefined &&
                h.p
                  .class("fact-more")
                  .children(h.a.attr("href", together.href).children("Choose one, with all it needs"))
            )
          )
        ]
      : []),
    ...(members.length > 0
      ? [
          Fact(
            h,
            kind === "service" ? "Does" : kind === "error" ? "Carries" : "Holds",
            h.div.children(Array.map(members, (group) => FieldList(h, group, names)))
          )
        ]
      : []),
    ...UsedBy(h, { kind, users })
  ]

  const words = [
    h.div
      .class("entry-head")
      .children(
        h.h3.children(h.a.class("entry-link").attr("href", `#${id}`).children(name, Icon(h, "link"))),
        h.p
          .class("entry-meta")
          .children(
            home !== undefined && h.a.attr("href", home.to).children(home.name),
            h.span.children(isNext === true ? `In the next version, ${since}` : `Since ${since}`),
            h.a.attr("href", sourceOf(source)).children("Source")
          ),
        Text(h, { of: id, document: docs, fences })
      ),
    (facts.length > 0 || lists.length > 0) &&
      h.div.class("entry-facts").children(
        facts.length > 0 && h.dl.class("facts").children(facts),
        ...Array.map(lists, ({ items, name: title = "" }) =>
          h.div
            .class("entry-list")
            .key(`list-${title}`)
            .children(
              title !== "" && h.h4(title),
              h.ul.children(
                Array.map(items, (to) => {
                  const { name: called, says } = knownAt(names, to)
                  return h.li
                    .key(to)
                    .children(
                      h.code.children(NameLink(h, { name: called, to })),
                      " ",
                      h.span.class("fact-says").children(Says(h, says))
                    )
                })
              )
            )
        )
      )
  ]

  const code = [
    shape !== undefined &&
      h.div.class("entry-shape").children(Sample(h, { key: `shape-${id}`, props: { code: shape } })),
    catching !== undefined &&
      h.div.class("entry-uses").children(Sample(h, { key: `catching-${id}`, props: { code: catching } })),
    (call !== undefined || examples.length > 0 || handling !== undefined || together?.code !== undefined) &&
      h.div.class("entry-uses").children(
        call !== undefined &&
          calls !== undefined &&
          CallView(h, { name, call, streams: Predicate.isTagged(channels, "Stream"), ...calls }),
        ...Array.map(examples, ({ code: sample, title }, index) =>
          h.figure
            .class("example")
            .key(`example-${index}`)
            .children(h.figcaption(title), Sample(h, { key: `example-${id}-${index}`, props: { code: sample } }))
        ),
        together?.code !== undefined &&
          h.figure
            .class("example")
            .key("together")
            .children(
              h.figcaption
                .class("example-head")
                .children("With all that it needs", h.a.attr("href", together.href).children("Choose other layers")),
              Sample(h, { key: `together-${id}`, props: { code: together.code } })
            ),
        handling !== undefined &&
          Fold(h, {
            words: "Handle every error",
            content: Sample(h, { key: `handling-${id}`, props: { code: handling } })
          })
      )
  ]

  return h.section
    .key(id)
    .class("entry")
    .attrs({ id, "data-part": id })
    .children(h.div.class("entry-words").children(...words), h.div.class("entry-code").children(...code))
}
