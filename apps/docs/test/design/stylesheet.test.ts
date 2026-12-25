import { assert, describe, it } from "@effect/vitest"
import { Array, Option } from "effect"
import { colorOf, contrast, type Ground, hexOf, inks, papers, rulesOf } from "../../src/design/stylesheet.ts"

const hex = (token: string, ground: Ground) =>
  Option.getOrUndefined(Option.map(colorOf(token, ground), (color) => hexOf(color)))

describe("the colors of the stylesheet", () => {
  it("are read as the browser reads them, on light and dark paper and on the canvas", () => {
    assert.strictEqual(hex("--paper", "light"), "#ecedf0")
    assert.strictEqual(hex("--paper", "dark"), "#2a2b2f")
    // The canvas has its own, which is another token's.
    assert.strictEqual(hex("--paper", "canvas"), hex("--canvas", "light"))
    assert.isUndefined(hex("--no-such-color", "light"))
  })

  it("have a contrast of 4.5 or more, as `/design` says", () => {
    const low = Array.flatMap(["light", "dark", "canvas"] as const, (ground) =>
      Array.flatMap(inks, (ink) =>
        Array.flatMap(papers, (paper) =>
          Option.match(Option.all([colorOf(ink, ground), colorOf(paper, ground)]), {
            onNone: () => [`${ink} on ${paper}, ${ground}, isn't read`],
            onSome: ([one, two]) => (contrast(one, two) < 4.5 ? [`${ink} on ${paper}, ${ground}`] : [])
          })
        )
      )
    )
    assert.deepStrictEqual(low, [])
  })

  it("come from the rules that count without a condition", () => {
    const rules = rulesOf("a, b { color: red; } @media (min-width: 1px) { a { color: blue; } } /* c { d: e; } */")
    assert.deepStrictEqual(rules, [{ selectors: ["a", "b"], declared: { color: "red" } }])
  })
})
