/** Two workflows side by side: what the second does otherwise, what that costs or saves, and every node that differs. */
import { Array, Option, Record, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, Router, UiSchema } from "effect/ui"
import { Html, HtmlCommand } from "effect/ui/html"
import { gpuFor, Machine } from "../../app/Machine.ts"
import type { Collection } from "../../data/Collection.ts"
import { fitOf, type Gpu } from "../../data/Gpus.ts"
import { lastOf } from "../../data/lastOf.ts"
import { GetCollection } from "../../data/queries.ts"
import { short } from "../../data/Time.ts"
import { GetOpened, GetShelf } from "../../open/commands.ts"
import { Glance } from "../../open/Glance.ts"
import { CompareRoute, DocsRoute } from "../../routes.ts"
import { Busy } from "../../ui/Busy.ts"
import { ButtonLink } from "../../ui/Button.ts"
import { Notice } from "../../ui/Notice.ts"
import { Shot } from "../../workflows/Shot.ts"
import { Comparing, type Shown } from "../compare/Comparing.ts"
import { Answer, Sentence } from "../compare/Lead.ts"
import { GetComparison } from "../compare/queries.ts"
import { ready } from "../compare/ready.ts"
import { closeTo, find, type Found, type Known, optionsFor, pairFor } from "../compare/sides.ts"
import { Take } from "../compare/Take.ts"
import { areStrangers, markdownOf, type One, programOf, type Two } from "../compare/words.ts"

const Message = UiSchema.TaggedEnum({
  Started: {},
  Picked: { side: Schema.Literals(["a", "b"]), id: Schema.String },
  Swapped: {},
  Showed: { show: Schema.optional(Schema.Literals(["a", "b"])) },
  LookedAt: { at: Schema.optional(Schema.String) }
})

type Route = typeof CompareRoute.Type

const nothing: Known = { recipes: [], cards: [] }
const knownFrom = lastOf((recipes: Known["recipes"], cards: Known["cards"]): Known => ({ recipes, cards }))
/** The two that the address asks for, with all that there is to choose from. */
const chosenOf = lastOf((known: Known, a: string | undefined, b: string | undefined) => {
  const ids = pairFor(known, { a, b })
  return { ids, a: find(known, ids.a), b: find(known, ids.b) }
})

interface Queries {
  readonly collection: AsyncResult.AsyncResult<Collection, unknown>
  readonly shelf: AsyncResult.AsyncResult<Known["cards"], unknown>
}
const knownIn = ({ collection, shelf }: Queries): Known =>
  knownFrom(
    AsyncResult.isSuccess(collection) ? collection.value.recipes : nothing.recipes,
    AsyncResult.isSuccess(shelf) ? shelf.value : nothing.cards
  )
const chosenFrom = (queries: Queries, { search }: Route) => chosenOf(knownIn(queries), search.a, search.b)

/** What to ask for of one that someone opened. */
const openedIn = (queries: Queries, route: Route, side: "a" | "b") =>
  Option.getOrUndefined(
    Option.map(
      Option.filter(chosenFrom(queries, route)[side], ({ card }) => card !== undefined),
      ({ id }) => ({ id })
    )
  )

const compared = ({ id, card }: Found) => ({ id, isOpened: card !== undefined })

/** What tells one from the other beside its picture. */
const saysOf = ({ recipe }: Found, isTimed: boolean, gpu: Gpu): string => {
  const { fits, seconds } = fitOf(recipe.cost, gpu)
  const { steps } = recipe.settings
  return Array.join(
    [
      ...(isTimed ? [fits ? short(seconds) : "No room for it"] : []),
      ...(steps === undefined ? [] : [steps === 1 ? "one step" : `${steps} steps`])
    ],
    ", "
  )
}

const Small = <M>(h: Html.H<M>, { card, recipe }: Found) =>
  card === undefined ? Shot(h, recipe, { sizes: "56px" }) : Glance(h, card)

/** Pairs that someone may want to look at next. */
const Others = <M>(h: Html.H<M>, pairs: Pairs, title: string) =>
  pairs.length > 0 &&
  h.section
    .class("compare-others")
    .attr("aria-labelledby", "others")
    .children(
      h.h2.attr("id", "others").children(title),
      h.ul.children(
        Array.map(pairs, ([one, other]) =>
          h.li.key(`${one.id} ${other.id}`).children(
            h.a
              .attr("href", DocsRoute.Compare.href({ search: { a: one.id, b: other.id } }))
              .children(
                h.span.class("pair").children(Small(h, one), Small(h, other)),
                h.span.children(h.strong(one.recipe.title), " and ", h.strong(other.recipe.title))
              )
          )
        )
      )
    )

type Pairs = ReadonlyArray<readonly [Found, Found]>

/** The pairs that are worth a look, without the one that is there. */
const pairsIn = (known: Known, { a, b }: { readonly a: string; readonly b: string }): Pairs =>
  Array.getSomes(
    Array.map(
      Array.filter(ready, (pair) => !((pair.a === a && pair.b === b) || (pair.a === b && pair.b === a))),
      (pair) => Option.all([find(known, pair.a), find(known, pair.b)])
    )
  )
/** One of two strangers with what is really like it. */
const nextTo = (known: Known, one: Found): Pairs =>
  Array.map(Array.take(closeTo(known, one), 2), (recipe) => [one, { id: recipe.id, recipe }] as const)

export const CompareNoDeps = Html.component({
  name: "Compare",
  props: Schema.Struct({ route: CompareRoute }),
  model: Schema.Struct({
    /** The page runs, so it can know what is on the shelf. */
    started: Schema.Boolean
  }),
  message: Message,
  reads: { machine: Machine },
  queries: {
    collection: { query: GetCollection, args: () => ({}) },
    shelf: { query: GetShelf, args: ({ model: { started } }) => (started ? {} : undefined) },
    openedA: {
      query: GetOpened,
      args: ({ props: { route }, queries }) => openedIn(queries, route, "a")
    },
    openedB: {
      query: GetOpened,
      args: ({ props: { route }, queries }) => openedIn(queries, route, "b")
    },
    comparison: {
      query: GetComparison,
      args: ({ props: { route }, queries }) => {
        const { a, b } = chosenFrom(queries, route)
        return Option.getOrUndefined(
          Option.map(Option.all([a, b]), ([one, other]) => ({ a: compared(one), b: compared(other) }))
        )
      },
      dropPrevious: true
    }
  }
}).make({
  init: ($) => $.set({ started: false }).run(HtmlCommand.waitForPaint(() => Message.Started())),
  update: ($, message) => {
    const { route } = $.props
    const { ids } = chosenFrom($.queries, route)
    const go = (search: Parameters<typeof Router.patchSearch<typeof DocsRoute, typeof route>>[2]) =>
      $.run(Router.patchSearch(DocsRoute, route, search).pipe(Command.asNoop))
    return Message.match(message, {
      Started: () => $.evolve({ started: true }),
      // The same one twice is no pair, so then the two change places.
      Picked: ({ id, side }) =>
        go({
          ...(side === "a" ? { a: id, b: id === ids.b ? ids.a : ids.b } : { a: id === ids.a ? ids.b : ids.a, b: id }),
          at: undefined
        }),
      Swapped: () => go({ a: ids.b, b: ids.a, at: undefined }),
      Showed: ({ show }) => go({ show }),
      LookedAt: ({ at }) => go({ at })
    })
  },
  head: ({ props: { route }, queries }) => {
    const { a, b } = chosenFrom(queries, route)
    return [
      Head.title(
        Option.match(Option.all([a, b]), {
          onNone: () => "Compare two workflows",
          onSome: ([one, other]) => `${one.recipe.title} and ${other.recipe.title}`
        })
      )
    ]
  },
  view: (h) => {
    const { route } = h.props
    const { search } = route
    const known = knownIn(h.queries)
    if (known.recipes.length === 0) {
      return h.div.class("page").children(h.h1("Compare two workflows"))
    }
    const { a, b, ids } = chosenFrom(h.queries, route)
    const sentence = Sentence(h, {
      a: ids.a,
      b: ids.b,
      from: optionsFor(known, b),
      to: optionsFor(known, a),
      onPick: (side, id) => Message.Picked({ side, id }),
      onSwap: Message.Swapped()
    })
    if (Option.isNone(a) || Option.isNone(b)) {
      const isLooking = !AsyncResult.isSuccess(h.queries.shelf)
      return h.div.class("page").children(
        sentence,
        isLooking
          ? Busy(h, { words: "Looking for the file" })
          : Notice(h, {
              weight: "wrong",
              title: "This browser doesn’t have one of the two",
              words:
                "A workflow that you open stays in the browser that you opened it in. Open the file again to compare it, or choose another one above.",
              actions: [
                ButtonLink(h, { look: "outline", href: DocsRoute.Yours.href() }).children("Open a file")
              ]
            })
      )
    }
    const gpu = gpuFor(h.reads.machine)
    const oneOf = ({ card, recipe }: Found, opened: typeof h.queries.openedA): One => ({
      recipe,
      isOpened: card !== undefined,
      isTimed: card === undefined || (AsyncResult.isSuccess(opened) && opened.value.opened?.like !== undefined)
    })
    const two: Two = { a: oneOf(a.value, h.queries.openedA), b: oneOf(b.value, h.queries.openedB) }
    const shown = (found: Found, isTimed: boolean): Shown => ({
      recipe: found.recipe,
      ...(found.card !== undefined && { card: found.card }),
      says: saysOf(found, isTimed, gpu)
    })
    const comparison = AsyncResult.value(h.queries.comparison)
    // Outside of the slots, whose type would make what it needs unknown.
    const instead = AsyncResult.isFailure(h.queries.comparison)
          ? Notice(h, {
              weight: "wrong",
              title: "These two can’t be compared",
              words: Option.match(AsyncResult.error(h.queries.comparison), {
                onNone: () => "Something went wrong on this page. Reload it to try again.",
                onSome: (error) =>
                  error._tag === "CannotRead" ? error.message : "One of them is not where this page looked for it."
              })
            })
          : Busy(h, { words: "Finding what is different" })
    return Comparing(h, {
      key: "comparing",
      props: {
        a: shown(a.value, two.a.isTimed),
        b: shown(b.value, two.b.isTimed),
        comparison: Option.getOrUndefined(comparison),
        show: search.show,
        at: search.at
      },
      onEmit: {
        Showed: ({ show }) => Message.Showed({ show }),
        LookedAt: ({ at }) => Message.LookedAt({ at })
      },
      slots: {
        lead: h.header.class("lead compare-lead").children(sentence, Answer(h, { two, comparison, gpu })),
        instead,
        after: h.div.children(
          Option.getOrUndefined(
            Option.map(comparison, (each) =>
              each.hunks.length === 0
                ? undefined
                : Take(h, {
                    key: "take",
                    props: {
                      text: markdownOf(two, each),
                      ...(!Record.isEmptyRecord(each.patch) && !areStrangers(each) && { program: programOf(each) })
                    }
                  })
            )
          ),
          Others(
            h,
            Option.exists(comparison, (each) => areStrangers(each))
              ? [...nextTo(known, a.value), ...nextTo(known, b.value)]
              : pairsIn(known, ids),
            "Other pairs"
          )
        )
      }
    })
  }
})

export const Compare = CompareNoDeps.pipe(
  Component.provide([GetCollection.layer, GetShelf.layer, GetOpened.layer, GetComparison.layer])
)
