/**
 * The question to the reference: a name, and a sentence about what the types
 * say. A choice in it only has what still has an answer.
 */
import { Array, Option, Schema } from "effect"
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { DocsRoute } from "../routes.ts"
import type { ChoiceOption } from "../ui/Choice.ts"
import { Pick } from "../ui/Pick.ts"
import { SearchField } from "../ui/SearchField.ts"
import { type Asked, chosenIn, type Counted, kindsFor, namesFor, plurals, type Relation, versionsFor } from "./asked.ts"
import { Kind, type Listing } from "./Data.ts"

/** What can be asked for. */
export const Part = Schema.Literals(["find", "kind", "since", "takes", "gives", "fails", "needs"])
export type Part = typeof Part.Type

const isKind = Schema.is(Kind)

interface Options<M> {
  readonly asked: Asked
  readonly listing: Option.Option<Listing>
  readonly onAsk: (part: Part, value: string) => M
}

/** What is chosen is always there to choose, also before the names are loaded. */
const optionsOf = (
  any: string,
  value: string,
  counted: ReadonlyArray<Counted>,
  nameOf: (value: string) => string = (each) => each
): ReadonlyArray<ChoiceOption> => [
  { value: "", label: any },
  ...(value === "" || Array.some(counted, (each) => each.value === value) ? [] : [{ value, label: nameOf(value) }]),
  ...Array.map(counted, (each) => ({ value: each.value, label: nameOf(each.value), note: `${each.count}` }))
]

const Sentence = <M>(h: Html.H<M>, { asked, listing, onAsk }: Options<M>) => {
  const counts = (read: (listing: Listing) => ReadonlyArray<Counted>) =>
    Option.match(listing, { onNone: () => [], onSome: (all) => read(all) })
  const Word = (part: Part, name: string, options: ReadonlyArray<ChoiceOption>) =>
    Pick(h, {
      key: part,
      props: { name, value: chosenIn(asked, part), options },
      onEmit: { Picked: ({ value }) => onAsk(part, value) }
    })
  const Name = (relation: Relation, name: string) =>
    Word(
      relation,
      name,
      optionsOf(
        "anything",
        chosenIn(asked, relation),
        counts((all) => namesFor(all, asked, relation))
      )
    )
  const several = isKind(asked.kind)
  const verb = (one: string, many: string) => (several ? many : one)
  /** A choice with the sign after it, which would begin a line without it. */
  const With = (part: Part, choice: View.Content<M>, sign: string) =>
    h.span.key(`${part}-with`).class("asked-part").children(choice, sign)
  // No `h.p`: a browser ends a paragraph where a `div` begins, and what opens under a choice is one.
  return h.div.class("asked").children(
    "Show ",
    Word(
      "kind",
      "What to show",
      optionsOf(
        "everything",
        asked.kind ?? "",
        counts((all) => kindsFor(all, asked)),
        (kind) => (isKind(kind) ? plurals[kind] : kind)
      )
    ),
    ` that ${verb("takes", "take")} `,
    With("takes", Name("takes", "What it takes"), ","),
    ` ${verb("gives", "give")} `,
    With("gives", Name("gives", "What it gives"), ","),
    " can fail with ",
    Name("fails", "What it can fail with"),
    ` and ${verb("needs", "need")} `,
    With("needs", Name("needs", "What it needs"), ","),
    " from ",
    With(
      "since",
      Word(
        "since",
        "The version it came with",
        optionsOf(
          "any version",
          asked.since ?? "",
          counts((all) => versionsFor(all, asked))
        )
      ),
      "."
    )
  )
}

/** Questions that many have, as links. */
const usual = (version: string) => [
  { says: "Returns ComfyClient", search: { gives: "ComfyClient" } },
  { says: "Takes ApiWorkflow", search: { takes: "ApiWorkflow" } },
  { says: "Fails with RunFailed", search: { fails: "RunFailed" } },
  { says: `New in ${version}`, search: { since: version } }
]

export const Finder = <M>(h: Html.H<M>, options: Options<M> & { readonly version: string }) => {
  const { asked, onAsk, version } = options
  return h.section
    .class("finder")
    .attr("aria-label", "Find an export")
    .children(
      SearchField(h, {
        name: "Find an export by its name",
        placeholder: "Find by name",
        value: asked.find ?? "",
        large: true,
        onType: (text) => onAsk("find", text)
      }),
      h.div
        .class("usual")
        .children(
          h.p.class("usual-says").attr("id", "usual").children("Try searching for"),
          h.ul
            .attr("aria-labelledby", "usual")
            .children(
              Array.map(usual(version), ({ says, search }) =>
                h.li
                  .key(says)
                  .children(h.a.class("usual-link").attr("href", DocsRoute.Reference.href({ search })).children(says))
              )
            )
        ),
      Sentence(h, options)
    )
}
