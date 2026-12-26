import { layer } from "@effect/vitest"
import { Effect, Layer, Schema, String } from "effect"
import { Component, Router, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import type { Asked } from "../../src/reference/asked.ts"
import type { Index, Listing } from "../../src/reference/Data.ts"
import { ReferenceNoDeps } from "../../src/reference/pages/IndexPage.ts"
import { GetIndex, GetListing } from "../../src/reference/queries.ts"
import { DocsRoute } from "../../src/routes.ts"
import { button } from "../ui/page.ts"

const [note, notes, full] = [
  "/reference/client/Notes#Note",
  "/reference/client/Notes#Notes",
  "/reference/client/Files#Full"
]
const listed = (name: string, more: Partial<Listing["exports"][number]>): Listing["exports"][number] => ({
  to: `/reference/client/${String.replace(name, ".", "#")}`,
  name,
  kind: "function",
  from: "effect-comfy",
  since: "0.1.0",
  says: [],
  takes: [],
  gives: [],
  fails: [],
  needs: [],
  ...more
})
const listing: Listing = {
  exports: [
    listed("Files.save", { takes: [note], fails: [full] }),
    listed("Notes.layer", { kind: "layer", gives: [notes] }),
    listed("Notes.read", { gives: [note], needs: [notes] }),
    listed("Notes.write", { takes: [note], needs: [notes], fails: [full] })
  ],
  names: { [note]: "Note", [notes]: "Notes", [full]: "Full" }
}
const index: Index = { version: "0.2.0", comfys: [], entries: [] }

const Message = UiSchema.TaggedEnum({ ChangedRoute: { route: DocsRoute } })
const Page = Html.component({
  name: "Page",
  props: Schema.Struct({ route: DocsRoute }),
  model: Schema.Struct({ route: DocsRoute }),
  message: Message
}).make({
  init: ({ props }) => props,
  update: { ChangedRoute: ($, { route }) => $.evolve({ route }) },
  subscriptions: ({ model }) => [
    Router.subscription(DocsRoute, model.route, (route) => Message.ChangedRoute({ route }))
  ],
  view: (h, { route }) =>
    h.main.children(
      DocsRoute.guards.Reference(route) ? ReferenceNoDeps(h, { key: "reference", props: { route } }) : null
    )
})

/** Someone opens the reference with this question. */
const opened = (search: Asked = {}) => {
  const route = DocsRoute.Reference({ search })
  return HtmlPlay.make(
    Page.pipe(
      Component.provide(
        Layer.mergeAll(
          GetIndex.toLayer(() => Effect.succeed(index)),
          GetListing.toLayer(() => Effect.succeed(listing)),
          Router.memory({ routes: DocsRoute, url: DocsRoute.print(route) })
        )
      )
    ),
    { route }
  )
}

const field = HtmlLocator.role("searchbox", { name: "Find a function or type" })
const link = (name: string) => HtmlLocator.role("link", { name })
const filters = HtmlLocator.role("group", { name: "Filters" })
const chip = Locator.className("search-filter")
const head = Locator.className("answers-head")
const menu = (name: string) => HtmlLocator.role("combobox", { name })

layer(TestHost.layer(), { buildPerTest: true })("the search of the reference", (it) => {
  it.effect("starts as one field with a few questions below it, and no filters", () =>
    Effect.gen(function* () {
      const play = yield* opened()
      yield* play.expect(field).toHaveValue("")
      yield* play
        .expect(link("Returns ComfyClient"))
        .toHaveAttribute("href", DocsRoute.Reference.href({ search: { gives: "ComfyClient" } }))
      yield* play.expect(filters).toBeAbsent()
      yield* play.expect(chip).toBeAbsent()
    })
  )

  it.effect("has what is asked for in the field, and nothing that says it a second time", () =>
    Effect.gen(function* () {
      const play = yield* opened({ gives: "Note" })
      yield* play.expect(chip).toHaveText("Returns Note")
      yield* play.expect(head).toHaveText("One export")
      yield* play.expect(link("Returns ComfyClient")).toBeAbsent()
      yield* play.click(button("Remove Returns Note"))
      yield* play.expect(chip).toBeAbsent()
      yield* play.expect(link("Returns ComfyClient")).toExist()
    })
  )

  it.effect("puts a filter that someone picks in the field, and has the row of them gone then", () =>
    Effect.gen(function* () {
      const play = yield* opened()
      yield* play.click(button("Filters"))
      yield* play.expect(link("Returns ComfyClient")).toBeAbsent()
      yield* play.click(menu("What it takes"))
      yield* play.click(HtmlLocator.role("option", { name: /^Note/ }))
      yield* play.expect(chip).toHaveText("Takes Note")
      yield* play.expect(head).toHaveText("2 exports")
      yield* play.expect(filters).toBeAbsent()

      // What is in the field is not among the others any more.
      yield* play.click(button("Filters"))
      yield* play.expect(menu("What it takes")).toBeAbsent()
      yield* play.click(menu("What it needs"))
      yield* play.click(HtmlLocator.role("option", { name: /^Notes/ }))
      yield* play.expect(chip).toHaveCount(2)
      yield* play.expect(head).toHaveText("One export")
    })
  )

  it.effect("takes a name along with the filters, and gives the last of them up to Backspace in an empty field", () =>
    Effect.gen(function* () {
      const play = yield* opened({ takes: "Note", fails: "Full" })
      yield* play.expect(chip).toHaveCount(2)
      yield* play.type(field, "write")
      yield* play.expect(head).toHaveText("One export")
      yield* play.keydown(field, "Escape")
      yield* play.expect(field).toHaveValue("")
      yield* play.expect(chip).toHaveCount(2)
      yield* play.keydown(field, "Backspace")
      yield* play.expect(chip).toHaveText("Takes Note")
      yield* play.type(field, "save")
      yield* play.click(button("Empty the field"))
      yield* play.expect(chip).toBeAbsent()
      yield* play.expect(field).toHaveValue("")
      yield* play.expect(link("Returns ComfyClient")).toExist()
    })
  )
})
