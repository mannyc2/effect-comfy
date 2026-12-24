import { assert, describe, it } from "@effect/vitest"
import { Array, Predicate, String } from "effect"
import { fitting, make, words, wrapped } from "../../../src/draw/internal/pen.ts"

describe("words", () => {
  // Each `|` is a place where Chrome can end a line.
  for (const marked of [
    "a |cat, |on |a |mat.",
    "two  |spaces",
    "a sun-|lit, |wide-|angle |shot",
    "cfg |-1, |not |3-|4",
    "file_name/of.safetensors",
    "why?|because",
    "hair|\u{2014}|red",
    "10\u{2013}|20 |steps\u{2026}|done",
    "f(x) |and |(a),|(b)",
    "\u{4e00}|\u{53ea}|\u{732b}\u{ff0c}|\u{5750}|\u{7740}\u{3002}",
    "\u{300c}\u{732b}\u{300d}|cat"
  ]) {
    it(`splits ${marked}`, () => {
      const text = String.replaceAll(marked, "|", "")
      // After every space, but not between two.
      const ends = String.split(String.replaceAll(marked, / (?!\|| )/gu, " |"), "|")
      assert.deepStrictEqual(words(text), ends)
    })
  }
})

// The lines in a box this many letters wide.
const linesIn = (text: string, letters: number, count = 9) => wrapped(text, letters, (each) => each.length, count)

// As much of a text as fits in this many letters, with one more after it.
const fit = (text: string, letters: number) => fitting(text, letters, (each) => Array.fromIterable(each).length, 1)

describe("fitting", () => {
  it("gives as much of a text as fits, with room for what comes after it", () => {
    for (const letters of [0, 1, 2, 31, 32, 33, 64, 65, 100, 999]) {
      assert.strictEqual(fit(String.repeat("a", 1000), letters), String.repeat("a", Math.max(0, letters - 1)))
      assert.strictEqual(
        fit(String.repeat("\u{1f600}", 1000), letters),
        String.repeat("\u{1f600}", Math.max(0, letters - 1))
      )
    }
    assert.strictEqual(fit("whole", 6), "whole")
  })
})

describe("wrapped", () => {
  it("puts as many words on a line as fit, and breaks one that is wider than the box", () => {
    assert.deepStrictEqual(linesIn("one two three", 7), ["one two ", "three"])
    assert.deepStrictEqual(linesIn("one incomprehensible", 7), ["one ", "incompr", "ehensib", "le"])
    assert.deepStrictEqual(linesIn("one\n\ntwo", 7), ["one", "", "two"])
    assert.lengthOf(linesIn("one two three four", 5, 2), 2)
  })

  it("measures little more of a long word than there is room for", () => {
    let measured = 0
    const lines = wrapped(
      String.repeat("a", 1_000_000),
      40,
      ({ length }) => {
        measured += length
        return length
      },
      10
    )
    assert.deepStrictEqual(
      lines,
      Array.makeBy(10, () => String.repeat("a", 40))
    )
    assert.isBelow(measured, 10_000)
  })
})

// A pen for which every letter is 10 wide.
const pen = () =>
  make(({ text }) => {
    const width = text.length * 10
    return { width, height: 12, ascent: 9, descent: 3, lines: [text], widths: [width], truncated: false }
  })

const type = { size: 12, color: "#ffffff" }

describe("A pen", () => {
  it("ends a text where it is told to, also one in several typefaces", () => {
    for (const [text, width] of [
      ["cats", 40],
      ["cats \u{732b} cats", 110]
    ] as const) {
      const { drawing, text: write } = pen()
      for (const anchor of ["start", "middle", "end"] as const) {
        write({ x: 200, y: 0 }, text, type, anchor)
      }
      const lefts = Array.flatMap(drawing().marks, (mark) =>
        Predicate.isTagged(mark, "Text") && String.startsWith(mark.lines[0] ?? "", "cats")
          ? [mark.x - (mark.anchor === "end" ? width : mark.anchor === "middle" ? width / 2 : 0)]
          : []
      )
      assert.deepStrictEqual(lefts, [200, 200 - width / 2, 200 - width])
    }
  })

  it("closes a box and a polygon, and leaves a line and an arc open", () => {
    const { arc, box, drawing, line, polygon } = pen()
    const corners = [
      { x: 0, y: 0 },
      { x: 9, y: 0 },
      { x: 9, y: 9 }
    ]
    box({ x: 0, y: 0, width: 9, height: 9 }, [1, 2, 3, 4], {})
    polygon(corners, {})
    line(corners, {})
    arc({ x: 0, y: 0 }, 9, 0, 2, {})
    assert.deepStrictEqual(
      Array.flatMap(drawing().marks, (mark) =>
        Predicate.isTagged(mark, "Path") ? Array.map(mark.outline.contours, ({ closed }) => closed) : []
      ),
      [true, true, false, false]
    )
  })

  it("names a part once, on the first of what it draws, and one within it by its own name", () => {
    const { box, drawing, part } = pen()
    const dot = () => box({ x: 0, y: 0, width: 1, height: 1 }, 0, {})
    dot()
    part("node-1", "node", "Load", () => {
      dot()
      dot()
      part("node-2", "node", "Save", () => {
        dot()
      })
      dot()
    })
    dot()
    assert.deepStrictEqual(
      Array.map(drawing().marks, ({ label, part: name }) => [name, label]),
      [
        ["canvas", undefined],
        ["node-1", "Load"],
        ["node-1", undefined],
        ["node-2", "Save"],
        ["node-1", undefined],
        ["canvas", undefined]
      ]
    )
  })

  it("leaves out a group in which nothing is drawn, and says how far another shows only when it fades", () => {
    const { box, drawing, group } = pen()
    group({ opacity: 0.5 }, () => {})
    for (const opacity of [0.5, 1]) {
      group({ opacity }, () => box({ x: 0, y: 0, width: 1, height: 1 }, 0, {}))
    }
    assert.deepStrictEqual(drawing().groups, [{ id: "g0", opacity: 0.5 }, { id: "g1" }])
  })
})
