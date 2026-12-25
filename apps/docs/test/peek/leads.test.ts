import { assert, describe, it } from "@effect/vitest"
import { Array, Option } from "effect"
import { areaOf } from "../../src/peek/leads.ts"

describe("which links have a card with the page they lead to", () => {
  it("are those to a guide, a step of one and a workflow", () => {
    assert.deepStrictEqual(areaOf("/guides/get-started"), Option.some("guides"))
    assert.deepStrictEqual(areaOf("/guides/get-started#install-it"), Option.some("guides"))
    assert.deepStrictEqual(areaOf("/workflows/galaxy-in-a-bottle"), Option.some("workflows"))
  })

  it("are not those to a list, to what someone opened, or to another site", () => {
    const others = [
      "/guides",
      "/workflows",
      "/workflows?make=image",
      "/workflows/yours",
      "/workflows/yours?file=a",
      "#a"
    ]
    assert.isTrue(Array.every([...others, "https://github.com/guides/a"], (to) => Option.isNone(areaOf(to))))
  })
})
