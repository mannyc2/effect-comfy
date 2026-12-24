import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, String } from "effect"
import * as Litegraph from "../../../src/draw/internal/litegraph.ts"
import * as Unfolding from "../../workflow/unfolding.ts"
import { specsOf, viewOf } from "../samples.ts"

const classes = specsOf(Unfolding.definitions)

// The size of the only node of a workflow, where every letter is 10 wide.
const sizeOf = Effect.fnUntraced(function* (node: object) {
  const { nodes } = yield* viewOf({ nodes: [{ id: 1, size: [10, 10], ...node }] }, classes)
  const { x, y } = Litegraph.sizeOf(Option.getOrThrow(Array.head(nodes)), (text) => text.length * 10)
  return [x, y]
})

const slot = (name: string, more: object = {}) => ({ name, type: "IMAGE", link: null, ...more })

// A node of a class that nobody knows, with a short title.
const plain = (inputs: ReadonlyArray<string>, outputs: ReadonlyArray<string>, more: object = {}) => ({
  type: "Plain",
  title: "P",
  inputs: Array.map(inputs, (name) => slot(name)),
  outputs: Array.map(outputs, (name) => ({ name, type: "IMAGE", links: null })),
  ...more
})

describe("The least size of a node", () => {
  it.effect("has room for the widest labels on its two sides, with a gap between them", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* sizeOf(plain(["a_long_name", "b"], ["short", "c"])), [110 + 50 + 45, 46])
      // One side alone needs no gap.
      assert.deepStrictEqual(yield* sizeOf(plain(["a_very_long_name"], [])), [160 + 40, 26])
      assert.deepStrictEqual(yield* sizeOf(plain([], ["a_very_long_name"])), [160 + 40, 26])
      assert.deepStrictEqual(yield* sizeOf(plain([], [])), [140, 26])
    })
  )

  it.effect("has room for its title, and for the name of a widget and its value", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* sizeOf(plain([], [], { title: "A title of twenty-six long" })), [260 + 39.9, 26])
      const field = (name: string) => plain([], [], { inputs: [slot(name, { widget: { name } })], widgets_values: [1] })
      assert.strictEqual((yield* sizeOf(field("strength")))[0], 210)
      assert.strictEqual((yield* sizeOf(field("strength_of_the_light")))[0], 210 + 104)
    })
  )

  it.effect("is what its file says where that is more", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* sizeOf(plain(["a"], ["b"], { size: [500, 26] })), [500, 26])
      assert.deepStrictEqual(yield* sizeOf(plain(["a"], ["b"], { size: [10, 400] })), [140, 400])
    })
  )

  // The editor makes a list's items anew when it opens a file, one too many for a moment.
  it.effect("has a row to spare below a list, but below that of an option only while it is empty", () =>
    Effect.gen(function* () {
      // What it shows for inputs that so many links feed, and how high it is.
      const shown = Effect.fnUntraced(function* (type: string, list: string, names: ReadonlyArray<string>) {
        const { nodes } = yield* viewOf(
          {
            nodes: [
              {
                id: 1,
                type,
                size: [10, 10],
                inputs: Array.map(names, (name, index) => slot(`${list}.${name}`, { link: index })),
                widgets_values_named: { prompt: "", model: "5.0 pro" }
              },
              plain([], ["IMAGE"], { id: 2 })
            ],
            links: Array.map(names, (_, index) => [index, 2, 0, 1, index, "IMAGE"])
          },
          classes
        )
        const node = Option.getOrThrow(Array.head(nodes))
        return [
          Array.filter(
            Array.map(node.inputs, ({ label }) => label),
            (label) => String.startsWith(label, "image")
          ),
          Litegraph.sizeOf(node, () => 0).y
        ]
      })
      const batch = (...names: ReadonlyArray<string>) => shown("BatchImagesNode", "images", names)
      assert.deepStrictEqual(yield* batch("image0"), [["images", "image0", "image1"], 3 * 20 + 6 + 20])
      assert.deepStrictEqual(yield* batch("image0", "image1"), [
        ["images", "image0", "image1", "image2"],
        4 * 20 + 6 + 20
      ])
      const pro = (...names: ReadonlyArray<string>) => shown("Seedream", "model.images", names)
      const [empty, one, two] = [yield* pro(), yield* pro("image_1"), yield* pro("image_1", "image_2")]
      assert.deepStrictEqual(
        Array.map([empty, one, two], ([labels]) => labels),
        [
          ["images", "image_1"],
          ["images", "image_1", "image_2"],
          ["images", "image_1", "image_2", "image_3"]
        ]
      )
      // An empty list is as high as one with a row more.
      assert.deepStrictEqual(
        Array.map([empty, one, two], ([, height]) => height),
        [296, 296, 316]
      )
    })
  )
})
