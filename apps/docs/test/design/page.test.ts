// @vitest-environment happy-dom
/** All parts of the kit on one page, each in all its states: what that page gives to a browser and to a screen reader. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option, pipe, Record, Schema, String } from "effect"
import { Router, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { ssr } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { Design } from "../../src/design/DesignPage.ts"
import { Finder } from "../../src/reference/Finder.ts"
import { DocsRoute } from "../../src/routes.ts"

/** A browser ends a paragraph where one of these begins, and puts the rest of it outside. */
const blocks =
  /^(?:address|article|aside|blockquote|details|dialog|div|dl|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|main|menu|nav|ol|p|pre|search|section|table|ul)$/

/** The blocks that a paragraph of this HTML holds, each with what comes before it. */
const blocksInParagraphs = (html: string): ReadonlyArray<string> =>
  pipe(
    Array.fromIterable(String.matchAll(html, /<(\/?)([a-z][\w-]*)(?:"[^"]*"|[^">])*>/g)),
    Array.reduce(
      { isInside: false, found: Array.empty<string>() },
      ({ found, isInside }, { 1: end, 2: tag = "", index = 0 }) =>
        tag === "p" && end === "/"
          ? { found, isInside: false }
          : {
              isInside: isInside || tag === "p",
              found:
                isInside && end === "" && blocks.test(tag)
                  ? [...found, String.slice(html, Math.max(0, index - 80), index + 40)]
                  : found
            }
    ),
    ({ found }) => found
  )

const Asked = UiSchema.TaggedEnum({ Asked: { value: Schema.String } })
const Question = Html.component({ name: "Question", message: Asked, model: Schema.Null }).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    Finder(h, {
      asked: {},
      listing: Option.none(),
      version: "0.1.0",
      isOpen: true,
      onOpen: () => Asked.Asked({ value: "" }),
      onAsk: (_, value) => Asked.Asked({ value }),
      onReset: Asked.Asked({ value: "" })
    })
})

const Page = Layer.merge(TestHost.layer(), Router.memory({ routes: DocsRoute, url: "/design" }))

layer(Page, { buildPerTest: true })("the page of the kit", (it) => {
  it("finds a block in a paragraph", () => {
    assert.lengthOf(blocksInParagraphs('<p class="a>b">On <span><div>A100</div></span> it</p><div>no</div>'), 1)
    assert.deepStrictEqual(blocksInParagraphs("<p>On <span>A100</span></p><div><p>it</p></div>"), [])
  })

  it.effect(
    "has no paragraph that a browser would end early, nor has the question to the reference",
    () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(blocksInParagraphs((yield* ssr(Design, {})).html), [])
        assert.deepStrictEqual(blocksInParagraphs((yield* ssr(Question, {})).html), [])
      }).pipe(Effect.scoped),
    // The first to render the whole page, which can take a busy machine over five seconds.
    30_000
  )

  it.effect("has each id once, and a name for whatever opens", () =>
    Effect.gen(function* () {
      const { container } = yield* ssr(Design, {})
      const ids = Array.map(Array.fromIterable(container.querySelectorAll("[id]")), ({ id }) => id)
      const twice = Record.filter(
        Array.groupBy(ids, (id) => id),
        (all) => all.length > 1
      )
      assert.deepStrictEqual(Record.keys(twice), [])
      const opens = Array.fromIterable(container.querySelectorAll("[role=listbox], [role=dialog]"))
      assert.isNotEmpty(opens)
      assert.deepStrictEqual(
        Array.map(
          Array.filter(opens, (each) => !each.hasAttribute("aria-label") && !each.hasAttribute("aria-labelledby")),
          ({ outerHTML }) => String.takeLeft(outerHTML, 200)
        ),
        []
      )
    }).pipe(Effect.scoped)
  )
})
