import { assert, describe, it } from "@effect/vitest"
import { Array } from "effect"
import type { Card } from "../../src/data/Opened.ts"
import { readable } from "../../src/open/Shelf.ts"

const card: Card = {
  id: "0a1b2c3d4e5f",
  file: "poster.json",
  at: 1_766_000_000_000,
  recipe: {
    id: "0a1b2c3d4e5f",
    title: "Poster",
    summary: "Makes a picture.",
    task: "image",
    date: "2025-12-17",
    opened: 0,
    bytes: 0,
    nodes: 7,
    parts: [],
    settings: {},
    cost: { load: 1, once: 1, step: 0.1, steps: 1, memory: 2, preferred: 0.5 },
    picture: { width: 1024, height: 1024 },
    place: { x: 0.5, y: 0.5 },
    kin: []
  },
  map: { width: 160, height: 90, boxes: [], wires: [] }
}

describe("the shelf", () => {
  it("leaves out a card that an older version of the site wrote, and keeps the others", () => {
    const { map: _, ...old } = { ...card, id: "f5e4d3c2b1a0" }
    assert.deepStrictEqual(
      Array.map(readable([old, card]), ({ id }) => id),
      [card.id]
    )
  })
})
