import { Option } from "effect"
import { describe, expect, it } from "@effect/vitest"
import type { Recipe } from "../../../src/data/Collection.ts"
import { ready } from "../../../src/tools/compare/ready.ts"
import { closeTo, find, optionsFor, pairFor } from "../../../src/tools/compare/sides.ts"

const recipe = (id: string, more: Partial<Recipe> = {}): Recipe => ({
  id,
  title: id,
  summary: "",
  task: "image",
  date: "2026-01-01",
  opened: 0,
  bytes: 0,
  nodes: 1,
  parts: [],
  settings: {},
  cost: { load: 0, once: 0, step: 1, steps: 1, memory: 8, preferred: 0.5 },
  picture: { width: 1, height: 1 },
  place: { x: 0, y: 0 },
  kin: [],
  coded: true,
  ...more
})
const known = {
  recipes: [
    recipe("one", { kin: ["closed", "two"], family: "FLUX" }),
    recipe("two"),
    recipe("three", { family: "FLUX" }),
    recipe("closed", { coded: false })
  ],
  cards: []
}

describe("pairFor", () => {
  it("shows a pair that is worth a look when nobody chose any", () => {
    expect(pairFor(known, {})).toEqual(ready[0])
  })
  it("puts the closest workflow beside one that is alone", () => {
    expect(pairFor(known, { a: "one" })).toEqual({ a: "one", b: "two" })
    expect(pairFor(known, { b: "one" })).toEqual({ a: "two", b: "one" })
  })
  it("keeps what someone chose", () => {
    expect(pairFor(known, { a: "two", b: "three" })).toEqual({ a: "two", b: "three" })
  })
})

describe("closeTo", () => {
  it("has the relatives first, then what is built around the same model", () => {
    const [one] = known.recipes
    expect(one === undefined ? [] : closeTo(known, { id: "one", recipe: one }).map(({ id }) => id)).toEqual([
      "two",
      "three"
    ])
  })
})

describe("optionsFor", () => {
  it("offers each workflow that can be compared once", () => {
    const options = optionsFor(known, find(known, "one"))
    expect(options.map(({ value }) => value)).toEqual(["two", "three", "one"])
    expect(Option.isNone(find(known, "closed"))).toBe(true)
  })
})
