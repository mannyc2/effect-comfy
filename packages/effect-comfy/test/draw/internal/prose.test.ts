import { assert, describe, it } from "@effect/vitest"
import { Array, Option, Predicate, String } from "effect"
import * as Pen from "../../../src/draw/internal/pen.ts"
import * as Prose from "../../../src/draw/internal/prose.ts"

const none = { margin: 0, indent: 0 }

// Every letter is one unit wide, and a line one high.
const sheet: Prose.Sheet = {
  size: 1,
  line: 1,
  color: "black",
  dialect: { github: true, pictures: true, blends: true, link: "blue", code: "black" },
  headings: [],
  paragraph: { above: 0, below: 0 },
  code: { fill: "none", padding: 0, taller: 0 },
  list: { ...none, indent: 2, nested: 2, between: 0 },
  trims: true,
  fence: { ...none, inset: 0, padding: 0, line: 1, radius: 0, fill: "none", dotted: false, wraps: true },
  quote: { ...none, padding: 0, bar: "black", opacity: 1 },
  table: { padding: 0, color: "black", boxed: false, least: 0, header: "none", rule: "black", headerRule: "black" },
  rule: { margin: 0, color: "black" }
}

const drawingOf = (source: string, width: number, height: number, own: Partial<Prose.Sheet>) => {
  const pen = Pen.make(({ text }) => {
    const { length } = text
    return { width: length, height: 1, ascent: 1, lines: [text], widths: [length], truncated: false }
  })
  Prose.draw(pen, source, { x: 0, y: 0, width, height }, { ...sheet, ...own })
  return pen.drawing().marks
}

// Where each piece of text is in a box this wide: its line, its column and what it says.
const placesIn = (source: string, width: number, own: Partial<Prose.Sheet> = {}, height = 40) =>
  Array.flatMap(drawingOf(source, width, height, own), (mark) =>
    Predicate.isTagged(mark, "Text")
      ? Array.map(mark.lines, (line, index) => [
          Math.floor(mark.y) + index,
          mark.x,
          String.replaceAll(line, "\u{a0}", " ")
        ])
      : []
  )

// The line that each of the words of a note is on.
const linesIn = (source: string, own: Partial<Prose.Sheet>) =>
  Array.map(placesIn(source, 40, own), ([line, , text]) => `${line} ${text}`)

/** A block of code whose text ends in `end`, and a paragraph. */
const codeThen = (end: string) => `\`\`\`\ncode${end}\n\`\`\`\n\nafter`

describe("draw", () => {
  it("breaks a word that is wider than the box, and one that nothing parts from it", () => {
    assert.deepStrictEqual(placesIn("an incomprehensible word", 10), [
      [0, 0, "an "],
      [1, 0, "incomprehe"],
      [2, 0, "nsible "],
      [3, 0, "word"]
    ])
    assert.deepStrictEqual(placesIn("**exactly 10** and **incomprehe**nsible", 10), [
      [0, 0, "exactly 10"],
      [1, 0, "and "],
      [2, 0, "incomprehe"],
      [3, 0, "nsible"]
    ])
  })

  it("draws no line below the box", () => {
    assert.lengthOf(placesIn(String.repeat("word ", 100), 5, {}, 3), 4)
  })

  it("has room beside code, but not where it goes on from one line to the next", () => {
    const code = { fill: "gray", padding: 1, taller: 0 }
    assert.deepStrictEqual(placesIn("a `code words` b", 8, { code }), [
      [0, 0, "a "],
      [0, 3, "code "],
      [1, 0, "words"],
      [1, 6, " b"]
    ])
    assert.deepStrictEqual(placesIn("`incomprehensible`.", 8, { code }), [
      [0, 1, "incompr"],
      [1, 0, "ehensibl"],
      [2, 0, "e"],
      [2, 2, "."]
    ])
  })

  it("leaves out one empty line at the end of a block of code only where it reads GitHub's Markdown", () => {
    const dialect = { ...sheet.dialect, github: false }
    const { fence } = sheet
    const own = { fence: { ...fence, wraps: false } }
    const after = (end: string, more: Partial<Prose.Sheet>) => Array.last(linesIn(codeThen(end), { ...own, ...more }))
    assert.deepStrictEqual(after("", {}), Option.some("1 after"))
    assert.deepStrictEqual(after("\n", {}), Option.some("1 after"))
    assert.deepStrictEqual(after("\n\n", {}), Option.some("2 after"))
    assert.deepStrictEqual(after("\n ", {}), Option.some("2 after"))
    assert.deepStrictEqual(after("\n", { dialect }), Option.some("2 after"))
  })

  it("has the larger margin of two blocks between them", () => {
    const own = {
      paragraph: { above: 1, below: 2 },
      list: { indent: 2, nested: 2, margin: 3, between: 1 },
      quote: { ...sheet.quote, margin: 4 },
      fence: { ...sheet.fence, margin: 5 }
    }
    assert.deepStrictEqual(linesIn("a\n\nb\n- c\n- d\n\n> e\n\nf\n```\ng\n```\nh", own), [
      "0 a",
      "3 b",
      "7 c",
      "9 d",
      "14 e",
      "19 f",
      "25 g",
      "31 h"
    ])
  })

  it("has a list right below words that are not a paragraph, where the look does not make them one", () => {
    const list = { indent: 2, nested: 2, margin: 3, between: 1 }
    const paragraph = { above: 0, below: 2 }
    const [tight, marked, loose] = ["- a\n  - b\n- c", "- *a*\n  - b\n- c", "- a\n\n  x\n  - b\n- c"]
    assert.deepStrictEqual(linesIn(tight, { list, paragraph, trims: false }), ["0 a", "1 b", "5 c"])
    assert.deepStrictEqual(linesIn(marked, { list, paragraph, trims: false }), ["0 a", "4 b", "8 c"])
    assert.deepStrictEqual(linesIn(loose, { list, paragraph, trims: false }), ["0 a", "3 x", "7 b", "11 c"])
    assert.deepStrictEqual(linesIn(tight, { list, paragraph, trims: true }), ["0 a", "4 b", "6 c"])
    assert.deepStrictEqual(linesIn(marked, { list, paragraph, trims: true }), ["0 a", "4 b", "6 c"])
  })

  it("has the margin of what a list or a quote ends with below all of it, unless the look leaves that out", () => {
    const own = { fence: { ...sheet.fence, margin: 5 } }
    for (const source of ["- ```\n  a\n  ```\n- b", "- ```\n  a\n  ```\n\nb", "> ```\n> a\n> ```\n\nb"]) {
      assert.deepStrictEqual(linesIn(source, { ...own, trims: false }), ["0 a", "6 b"])
      assert.deepStrictEqual(linesIn(source, { ...own, trims: true }), ["0 a", "1 b"])
    }
  })

  it("shares the width of a table by what its columns need, with a line between rows", () => {
    assert.deepStrictEqual(placesIn("|a|bb|\n|-|-:|\n|ccc|d|\n|e|f|", 10), [
      [0, 2.5, "a"],
      [0, 8, "bb"],
      [2, 0, "ccc"],
      [2, 9, "d"],
      [4, 0, "e"],
      [4, 9, "f"]
    ])
  })

  it("has a cell in the middle of a row that another makes higher", () => {
    assert.deepStrictEqual(placesIn("|a|b|\n|-|-|\n|x y z|w|", 2), [
      [0, 0, "a"],
      [0, 1, "b"],
      [2, 0, "x "],
      [3, 0, "y "],
      [4, 0, "z"],
      [3, 1, "w"]
    ])
  })

  it("does not break words to fit a table in", () => {
    assert.deepStrictEqual(placesIn("|aaaa|bbbb|\n|-|-|", 4), [
      [0, 0, "aaaa"],
      [0, 4, "bbbb"]
    ])
  })

  it("has lines around each cell that two cells share, and the cells only as wide as they need to be", () => {
    const table = { ...sheet.table, boxed: true, padding: 1, least: 5 }
    const source = "|a|bb|\n|-|-:|\n|cccc|d|"
    assert.deepStrictEqual(placesIn(source, 40, { table }), [
      [2, 2, "a"],
      [2, 9, "bb"],
      [6, 2, "cccc"],
      [6, 9, "d"]
    ])
    assert.deepStrictEqual(
      Array.flatMap(drawingOf(source, 40, 40, { table }), (mark) =>
        Predicate.isTagged(mark, "Rect") ? [[mark.x, mark.y, mark.width, mark.height]] : []
      ),
      [
        [0.5, 0.5, 7, 4],
        [7.5, 0.5, 5, 4],
        [0.5, 4.5, 7, 4],
        [7.5, 4.5, 5, 4]
      ]
    )
    assert.deepStrictEqual(linesIn(`${source}\n\nb`, { table }), ["2 a", "2 bb", "6 cccc", "6 d", "9 b"])
  })
})
