import { assert, describe, it } from "@effect/vitest"
import { Array, Record, Result, Schema } from "effect"
import { PromptElement } from "../../src/workflow/index.ts"

const read = Schema.decodeUnknownResult(PromptElement.PromptElement)

const problem = (value: unknown) =>
  Result.match(read(value), { onFailure: ({ message }) => message, onSuccess: () => "" })

const lighthouse = { type: "obj", bbox: [150, 100, 900, 450], desc: "a white lighthouse" }

const boxed = (top: number, left: number, bottom: number, right: number) => ({
  ...lighthouse,
  bbox: [top, left, bottom, right]
})

const sorted = "Expected [top, left, bottom, right] with the top above the bottom and the left before the right, got"

describe("PromptElement", () => {
  // As ComfyUI's Create Bounding Boxes writes them, but for a text box without words, whose `text` it leaves empty.
  it("takes a thing without a description, one with colors, and words", () => {
    const elements = [
      { type: "obj", bbox: [0, 0, 1000, 1000], desc: "" },
      { ...lighthouse, color_palette: ["#F5F5F0", "#C0392B"] },
      { type: "text", bbox: [50, 500, 200, 950], text: "OPEN DAY", desc: "hand-painted capitals" }
    ]
    assert.deepStrictEqual<ReadonlyArray<unknown>>(
      Array.map(elements, (element) => Result.getOrThrow(read(element))),
      elements
    )
  })

  it("gives the keys in the order that Ideogram 4 was trained on, and only those it knows", () => {
    const given = {
      note: "mine",
      color_palette: ["#F5F5F0"],
      desc: "hand-painted capitals",
      text: "OPEN DAY",
      bbox: [50, 500, 200, 950],
      type: "text"
    }
    assert.deepStrictEqual(Record.keys<string, unknown>(Result.getOrThrow(read(given))), [
      "type",
      "bbox",
      "text",
      "desc",
      "color_palette"
    ])
  })

  it.each<readonly [what: string, value: unknown, message: string]>([
    ["is upside down", boxed(900, 100, 150, 450), `${sorted} [900, 100, 150, 450]\n  at ["bbox"]`],
    ["has its left and right swapped", boxed(150, 450, 900, 100), `${sorted} [150, 450, 900, 100]\n  at ["bbox"]`],
    ["has no height", boxed(150, 100, 150, 450), `${sorted} [150, 100, 150, 450]\n  at ["bbox"]`],
    ["has no width", boxed(150, 100, 900, 100), `${sorted} [150, 100, 900, 100]\n  at ["bbox"]`],
    ["ends past the edge", boxed(150, 100, 1300, 450), 'Expected a value between 0 and 1000\n  at ["bbox"][2]'],
    ["starts before it", boxed(150, -20, 900, 450), 'Expected a value between 0 and 1000\n  at ["bbox"][1]'],
    ["is in fractions", boxed(0.15, 0.1, 0.9, 0.45), 'Expected an integer\n  at ["bbox"][0]'],
    ["has three edges", { ...lighthouse, bbox: [150, 100, 900] }, 'Missing key\n  at ["bbox"][3]']
  ])("refuses a box that %s", (_, value, message) => {
    assert.strictEqual(problem(value), message)
  })

  it("refuses words that are not there, a sixth color, and one in small letters", () => {
    const words = { type: "text", bbox: [50, 500, 200, 950], desc: "hand-painted capitals" }
    assert.strictEqual(problem(words), 'Missing key\n  at ["text"]')
    assert.strictEqual(problem({ ...words, text: "" }), 'Expected a value with a length of at least 1\n  at ["text"]')
    assert.strictEqual(
      problem({ ...lighthouse, color_palette: Array.replicate("#F5F5F0", 6) }),
      'Expected a value with a length of at most 5\n  at ["color_palette"]'
    )
    assert.strictEqual(
      problem({ ...lighthouse, color_palette: ["#f5f5f0"] }),
      'Expected a color in capitals, such as #F5C542\n  at ["color_palette"][0]'
    )
  })

  it("tells a language model what each key is for, and how to write it", () => {
    const edge = { type: "integer", minimum: 0, maximum: 1000 }
    const bbox = {
      type: "array",
      prefixItems: [edge, edge, edge, edge],
      minItems: 4,
      maxItems: 4,
      description: "Top, left, bottom and right, in thousandths of the picture's height and width"
    }
    const desc = { type: "string", description: "What it looks like" }
    const color_palette = {
      type: "array",
      items: { type: "string", pattern: "^#[0-9A-F]{6}$" },
      maxItems: 5,
      description: "Up to five colors, such as #F5C542"
    }
    const text = { type: "string", minLength: 1, description: "The words to draw, letter for letter" }
    assert.deepStrictEqual(Schema.toJsonSchemaDocument(PromptElement.PromptElement).schema, {
      anyOf: [
        {
          type: "object",
          properties: { type: { type: "string", enum: ["obj"] }, bbox, desc, color_palette },
          required: ["type", "bbox", "desc"],
          additionalProperties: true
        },
        {
          type: "object",
          properties: { type: { type: "string", enum: ["text"] }, bbox, text, desc, color_palette },
          required: ["type", "bbox", "text", "desc"],
          additionalProperties: true
        }
      ]
    })
  })
})
