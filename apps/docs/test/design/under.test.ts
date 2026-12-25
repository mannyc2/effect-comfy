import { assert, describe, it, vi } from "@effect/vitest"
import { Effect } from "effect"
import { countPictures } from "../../src/design/under.ts"

/** As much of a stylesheet as is read here. Outside a browser there is none. */
class List extends Array<object> {}
class Rule {
  readonly cssRules = new List()
  selectorText: string
  constructor(selectorText: string) {
    this.selectorText = selectorText
  }
}

describe("the pictures of what a pointer brings about", () => {
  it.effect("are drawn by the page's own rules, which are as they were when the page is left", () =>
    Effect.gen(function* () {
      const plain = new Rule(".button")
      const hovered = new Rule(".button:hover")
      const inside = new Rule(".field:focus-within")
      const condition = { cssRules: new List(inside) }
      vi.stubGlobal("CSSStyleRule", Rule)
      vi.stubGlobal("CSSRuleList", List)
      vi.stubGlobal("document", { styleSheets: [{ cssRules: new List(plain, hovered, condition) }] })
      yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllGlobals()))

      yield* Effect.scoped(
        Effect.andThen(
          countPictures,
          Effect.sync(() => {
            assert.strictEqual(plain.selectorText, ".button")
            assert.strictEqual(
              hovered.selectorText,
              '.button:is(:hover, [data-under="hover"], :has([data-under="hover"]))'
            )
            assert.strictEqual(inside.selectorText, '.field:is(:focus-within, :has([data-under="focus"]))')
          })
        )
      )
      assert.strictEqual(hovered.selectorText, ".button:hover")
      assert.strictEqual(inside.selectorText, ".field:focus-within")
    })
  )
})
