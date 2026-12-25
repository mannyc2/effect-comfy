import { assert, describe, it } from "@effect/vitest"
import { Array, Option, Schema, String } from "effect"
import { known, understand, type Word } from "../../src/painter/Words.ts"

const wordsIn = (prompt: string) => Array.map(understand(prompt).words, ({ word }) => word)
const colorsIn = (prompt: string) => understand(prompt).colors
const saidIn = (prompt: string, word: Word) =>
  Option.getOrUndefined(Array.findFirst(understand(prompt).words, (said) => said.word === word))

// The words that a prompt puts in its bottle.
const inBottle = (prompt: string) =>
  Array.map(
    Array.filter(understand(prompt).words, ({ within }) => within === true),
    ({ word }) => word
  )

// What the generated prompts are made of.
const phrases = [
  ...known.subjects,
  ...known.places,
  ...known.skies,
  ...known.colors,
  "no",
  "without",
  "and",
  "or",
  "in",
  "inside",
  "with",
  "a",
  "of",
  "on",
  ",",
  "cat"
]

describe("understand", () => {
  it("reads the example that ComfyUI starts with", () => {
    const prompt = "beautiful scenery nature glass bottle landscape, , purple galaxy bottle,"
    assert.deepStrictEqual(wordsIn(prompt), ["bottle", "galaxy"])
    assert.strictEqual(saidIn(prompt, "galaxy")?.color, "purple")
    assert.deepStrictEqual(inBottle(prompt), ["galaxy"])
    assert.deepStrictEqual(colorsIn(prompt), [])
  })

  it("finds words in any case and between any marks", () => {
    assert.deepStrictEqual(wordsIn("A LIGHTHOUSE!(sea:1.2)\n[storm]"), ["lighthouse", "sea", "storm"])
    assert.deepStrictEqual(wordsIn("Hot-Air Balloon, snow_covered forest"), ["balloon", "snow", "forest"])
  })

  it("takes the longest phrase it knows", () => {
    assert.deepStrictEqual(wordsIn("northern lights over a log cabin"), ["aurora", "cabin"])
    // Not a night full of stars and a moon called full, nor a whole picture in blue.
    assert.deepStrictEqual(wordsIn("full moon"), ["moon"])
    assert.deepStrictEqual(wordsIn("clear blue sky"), ["day"])
    assert.deepStrictEqual(colorsIn("clear blue sky"), [])
    // Every mountain has snow on it, so this asks for no winter.
    assert.deepStrictEqual(wordsIn("snow-capped mountains"), ["mountains"])
  })

  it("counts synonyms once, and plurals as many", () => {
    assert.deepStrictEqual(wordsIn("a yacht, a ship and a sail boat on the ocean waves"), ["sailboat", "sea"])
    assert.isTrue(saidIn("sailboats at dawn", "sailboat")?.many)
    assert.isTrue(saidIn("a balloon, and more balloons", "balloon")?.many)
    assert.isFalse(saidIn("a sailboat at dawn", "sailboat")?.many)
    assert.deepStrictEqual(wordsIn("poppies and daisies by the beaches"), ["flowers", "beach"])
  })

  it("gives a color to what comes after it, or else to the whole picture", () => {
    assert.strictEqual(saidIn("a red lighthouse", "lighthouse")?.color, "red")
    assert.strictEqual(saidIn("a crimson old lighthouse", "lighthouse")?.color, "red")
    assert.strictEqual(saidIn("a red and white lighthouse", "lighthouse")?.color, "red")
    assert.deepStrictEqual(colorsIn("a red lighthouse"), [])
    // A forest has no paint of its own, and "over" ends what a color is said of.
    assert.deepStrictEqual(colorsIn("a teal forest"), ["teal"])
    assert.deepStrictEqual(colorsIn("a red sky over a cabin"), ["red"])
    assert.isUndefined(saidIn("a red sky over a cabin", "cabin")?.color)
    assert.deepStrictEqual(colorsIn("cabin, in teal and orange tones"), ["teal"])
  })

  it("leaves out what it is told to", () => {
    const { without, words } = understand("a lake without clouds or birds and rain, mountains")
    assert.deepStrictEqual(without, ["clouds", "birds", "rain"])
    assert.deepStrictEqual(
      Array.map(words, ({ word }) => word),
      ["lake", "mountains"]
    )
    assert.deepStrictEqual(understand("no trees, moon").without, ["forest"])
    assert.deepStrictEqual(wordsIn("a sky with stars and a moon, no moon"), ["stars"])
    assert.deepStrictEqual(colorsIn("a lake, no red clouds"), [])
  })

  it("puts in the bottle what the prompt puts there", () => {
    assert.deepStrictEqual(inBottle("a cabin in a snowy forest inside a bottle, night"), ["cabin", "snow", "forest"])
    assert.deepStrictEqual(inBottle("mountains, sunset, in a glass jar"), ["mountains", "sunset"])
    assert.deepStrictEqual(inBottle("a desert in a bottle under the northern lights"), ["desert"])
    assert.deepStrictEqual(inBottle("a glass bottle with a lake inside on a beach at dusk"), ["lake"])
    assert.deepStrictEqual(inBottle("a bottle on a beach with a galaxy inside"), ["galaxy"])
    assert.deepStrictEqual(inBottle("a flask full of stars, desert"), ["stars"])
    assert.deepStrictEqual(inBottle("stormy sea bottle"), ["storm", "sea"])
    assert.deepStrictEqual(inBottle("a bottle in a snowy forest"), [])
    assert.deepStrictEqual(inBottle("a glass bottle landscape with mountains"), [])
    assert.deepStrictEqual(inBottle("a cabin in a snowy forest"), [])
  })

  it("ignores what it doesn't know", () => {
    assert.deepStrictEqual(wordsIn("a portrait of a cat, masterpiece, 8k"), [])
    assert.deepStrictEqual(wordsIn("toString constructor __proto__ hasOwnProperty"), [])
    assert.deepStrictEqual(wordsIn(""), [])
  })

  it.prop(
    "says each word once, and none that is left out",
    { prompts: Schema.Array(Schema.Literals(phrases)) },
    ({ prompts }) => {
      const prompt = Array.join(prompts, " ")
      const { without } = understand(prompt)
      const words = wordsIn(prompt)
      return (
        Array.dedupe(words).length === words.length && Array.isReadonlyArrayEmpty(Array.intersection(words, without))
      )
    }
  )

  it.prop("gives every text a number of its own", { a: Schema.String, b: Schema.String }, ({ a, b }) =>
    a === b ? understand(a).text === understand(b).text : understand(a).text !== understand(b).text
  )
})

describe("known", () => {
  it("suggests only what is understood", () => {
    for (const phrase of [...known.subjects, ...known.places, ...known.skies]) {
      const { colors, words } = understand(phrase)
      assert.strictEqual(words.length, 1, phrase)
      assert.strictEqual(colors.length, 0, phrase)
    }
    for (const phrase of known.colors) {
      const { colors, words } = understand(phrase)
      assert.strictEqual(colors.length, 1, phrase)
      assert.strictEqual(words.length, 0, phrase)
    }
  })

  it("suggests nothing twice", () => {
    const all = [...known.subjects, ...known.places, ...known.skies, ...known.colors]
    assert.strictEqual(Array.dedupe(all).length, all.length)
    assert.isTrue(Array.every(all, (phrase) => phrase === String.toLowerCase(phrase)))
  })
})
