/**
 * The question to the reference: one field, with a name that someone types and
 * what else they ask for as filters in it. Before there is a question, there
 * are a few that many have. The filters to choose from come once someone wants
 * them, and those that are chosen are in the field and not there any more. A
 * choice only has what still has an answer.
 */
import { Array, Option, Schema, String } from "effect"
import type { Html } from "effect/ui/html"
import { DocsRoute } from "../routes.ts"
import { Button } from "../ui/Button.ts"
import type { ChoiceOption } from "../ui/Choice.ts"
import { Pick } from "../ui/Pick.ts"
import { SearchField } from "../ui/SearchField.ts"
import { type Asked, chosenIn, type Counted, isAsked, kindsFor, namesFor, plurals, versionsFor } from "./asked.ts"
import { Kind, type Listing } from "./Data.ts"

/** What can be asked for. */
export const Part = Schema.Literals(["find", "kind", "takes", "gives", "fails", "needs", "since"])
export type Part = typeof Part.Type

const isKind = Schema.is(Kind)
const kindOf = (value: string): string => (isKind(value) ? String.capitalize(plurals[value]) : value)

type FilterPart = Exclude<Part, "find">

const filters: ReadonlyArray<{
  readonly part: FilterPart
  /** On its button. */
  readonly name: string
  /** What the button is for, for those who hear the page. */
  readonly asks: string
  /** In the field, once it is chosen. */
  readonly label: (value: string) => string
  readonly counts: (listing: Listing, asked: Asked) => ReadonlyArray<Counted>
}> = [
  { part: "kind", name: "Kind", asks: "What to show", label: kindOf, counts: kindsFor },
  ...Array.map(
    [
      { part: "takes", name: "Takes", asks: "What it takes" },
      { part: "gives", name: "Returns", asks: "What it returns" },
      { part: "fails", name: "Fails with", asks: "What it can fail with" },
      { part: "needs", name: "Needs", asks: "What it needs" }
    ] as const,
    (each) => ({
      ...each,
      label: (value: string) => `${each.name} ${value}`,
      counts: (listing: Listing, asked: Asked) => namesFor(listing, asked, each.part)
    })
  ),
  {
    part: "since",
    name: "New in",
    asks: "The version it came with",
    label: (value) => `New in ${value}`,
    counts: versionsFor
  }
]

const optionsOf = (part: FilterPart, counted: ReadonlyArray<Counted>): ReadonlyArray<ChoiceOption> =>
  Array.map(counted, ({ count, value }) => ({
    value,
    label: part === "kind" ? kindOf(value) : value,
    note: `${count}`
  }))

/** Questions that many have, as links. */
const usual = (version: string) => [
  { says: "Returns ComfyClient", search: { gives: "ComfyClient" } },
  { says: "Takes ApiWorkflow", search: { takes: "ApiWorkflow" } },
  { says: "Fails with RunFailed", search: { fails: "RunFailed" } },
  { says: `New in ${version}`, search: { since: version } }
]

export const Finder = <M>(
  h: Html.H<M>,
  options: {
    readonly asked: Asked
    readonly listing: Option.Option<Listing>
    readonly version: string
    /** Someone wants to see the filters. */
    readonly isOpen: boolean
    readonly onOpen: (isOpen: boolean) => M
    readonly onAsk: (part: Part, value: string) => M
    readonly onReset: M
  }
) => {
  const { asked, isOpen, listing, onAsk, onOpen, onReset, version } = options
  const chosen = Array.filter(filters, ({ part }) => chosenIn(asked, part) !== "")
  const rest = Array.difference(filters, chosen)
  return h.section
    .class("finder")
    .attr("aria-label", "Find an export")
    .children(
      h.div.class("finder-bar").children(
        SearchField(h, {
          name: "Find a function or type",
          placeholder: chosen.length === 0 ? "Find a function or type" : "Name",
          value: asked.find ?? "",
          large: true,
          onType: (text) => onAsk("find", text),
          filters: Array.map(chosen, ({ label, part }) => ({
            label: label(chosenIn(asked, part)),
            onRemove: onAsk(part, "")
          })),
          onClear: onReset
        }),
        rest.length > 0 &&
          Button(h, { look: "outline", onPress: onOpen(!isOpen) })
            .class("finder-more")
            .attrs({ "aria-expanded": `${isOpen}`, "aria-controls": "filters" })
            .children("Filters")
      ),
      isOpen
        ? h.div
            .key("filters")
            .class("finder-filters")
            .attrs({ id: "filters", role: "group", "aria-label": "Filters" })
            .children(
              Array.map(rest, ({ asks, counts, name, part }) =>
                Pick(h, {
                  key: part,
                  props: {
                    name: asks,
                    look: "button",
                    value: "",
                    shown: name,
                    options: Option.match(listing, {
                      onNone: () => [],
                      onSome: (all) => optionsOf(part, counts(all, asked))
                    })
                  },
                  onEmit: { Picked: ({ value }) => onAsk(part, value) }
                })
              )
            )
        : !isAsked(asked) &&
            h.div
              .key("usual")
              .class("usual")
              .children(
                h.p.class("usual-says").attr("id", "usual").children("Try"),
                h.ul
                  .attr("aria-labelledby", "usual")
                  .children(
                    Array.map(usual(version), ({ says, search }) =>
                      h.li
                        .key(says)
                        .children(
                          h.a.class("usual-link").attr("href", DocsRoute.Reference.href({ search })).children(says)
                        )
                    )
                  )
              )
    )
}
