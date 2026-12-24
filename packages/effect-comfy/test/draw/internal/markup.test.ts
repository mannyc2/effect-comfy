import { assert, describe, it } from "@effect/vitest"
import { Array, Option, Predicate, String } from "effect"
import * as Markup from "../../../src/draw/internal/markup.ts"

const type = { size: 10, color: "black" }
const github: Markup.Dialect = { github: true, pictures: true, blends: true, link: "blue", code: "green" }
const canvas: Markup.Dialect = { github: false, pictures: false, blends: false, link: "blue", code: "green" }

// How a stretch of words is set, but for what is as in any other.
const written = ({ style, text }: Markup.Run): string => {
  const { isCode, through, type: set, under } = style
  const marks = [
    ...(set.weight === undefined ? [] : [`${set.weight}`]),
    ...(set.italic === true ? ["italic"] : []),
    ...(isCode ? ["code"] : []),
    ...Option.toArray(Option.map(under, (color) => `under ${color}`)),
    ...Option.toArray(Option.map(through, (color) => `through ${color}`)),
    ...(set.color === "black" ? [] : [set.color])
  ]
  return Array.isReadonlyArrayNonEmpty(marks) ? `${text} (${Array.join(marks, ", ")})` : text
}

const wordsIn = (source: string, dialect: Markup.Dialect = github): ReadonlyArray<string> => {
  const document = Markup.read(source, dialect)
  return Array.flatMap(Markup.shownOf(document.blocks, document), (block) =>
    Predicate.isTagged(block, "Paragraph") || Predicate.isTagged(block, "Heading")
      ? Array.map(Markup.runsOf(block.content, type, document), (run) => written(run))
      : []
  )
}

describe("the words of a note", () => {
  it("are set by the tags of HTML as by Markdown's own marks", () => {
    const words = [
      "a ",
      "bold (700)",
      ", ",
      "italic (italic)",
      ", ",
      "gone (through black)",
      ", ",
      "there (under blue, blue)",
      " and ",
      "x (code, green)"
    ]
    assert.deepStrictEqual(wordsIn("a **bold**, *italic*, ~~gone~~, [there](x) and `x`"), words)
    assert.deepStrictEqual(
      wordsIn('a <b>bold</b>, <em>italic</em>, <del>gone</del>, <a href="x">there</a> and <CODE>x</CODE>'),
      words
    )
    assert.deepStrictEqual(wordsIn("<u>under</u>"), ["under (under black)"])
  })

  it("are set by a tag until it is closed, whatever ends before that", () => {
    assert.deepStrictEqual(wordsIn("<b>a *b</b> c* <b><b>d</b> e</b> f</b> g"), [
      "a  (700)",
      "b (700, italic)",
      " c (italic)",
      " ",
      "d e (700)",
      " f g"
    ])
  })

  it("have no tag that the editor does not know, and no comment", () => {
    assert.deepStrictEqual(wordsIn('x <mark>y</mark> <!-- <b> --> z <Picture 1>, <one two="3 > 2">w'), ["x y z , w"])
    assert.deepStrictEqual(wordsIn("x <!-- y"), ["x "])
  })

  it("have the brackets that are not a tag", () => {
    assert.deepStrictEqual(wordsIn("\\<b> &lt;i> `<b>` 1 < 2 > 0 <3"), [
      "<b> <i> ",
      "<b> (code, green)",
      " 1 < 2 > 0 <3"
    ])
    const code = Markup.read("```\n<b>a</b> [x](y:z)\n```", canvas)
    assert.deepStrictEqual(
      Array.map(code.blocks, (block) =>
        Predicate.isTagged(block, "CodeBlock") ? Markup.codeOf(block.value, code) : ""
      ),
      ["<b>a</b> [x](y:z)"]
    )
  })

  it("begin a line at a tag that is a block, and are nothing where there are only tags", () => {
    assert.deepStrictEqual(wordsIn("<div>\n<p>a</p>\n\n<p>b</p> <p>c</p>d<br>e</div>\n\n</details>\n\n<br>"), [
      "a",
      "b",
      "\n",
      "c",
      "\n",
      "d",
      "\n",
      "e",
      "\n"
    ])
  })

  it("are a heading in the tags of one", () => {
    const document = Markup.read("<h2>A title</h2>\n\n<header>none</header>", github)
    assert.deepStrictEqual(
      Array.map(Markup.shownOf(document.blocks, document), (block) =>
        Predicate.isTagged(block, "Heading") ? block.level : "not one"
      ),
      [2, "not one"]
    )
    assert.deepStrictEqual(wordsIn("<h2>A title</h2>"), ["A title"])
  })

  it("are on lines of their own for a picture, and only where the look has pictures", () => {
    for (const picture of ["![a cat](cat.png)", '<img src="cat.png" alt="a cat">', "<img alt='a cat'/>"]) {
      assert.deepStrictEqual(wordsIn(`see ${picture} there`), ["see ", "\n", "a cat", "\n", " there"])
      assert.deepStrictEqual(wordsIn(`see ${picture} there`, canvas), ["see there"])
    }
    assert.deepStrictEqual(wordsIn("![](cat.png) <img src=x> there"), [" there"])
  })

  it("are a link in one look where they are only an address in the other", () => {
    const text = "https://a.b www.c.d <https://e.f> [g](h:i) <lora:j:1> [https://k.l](https://k.l)"
    assert.deepStrictEqual(wordsIn(text), [
      "https://a.b (under blue, blue)",
      " ",
      "www.c.d (under blue, blue)",
      " ",
      "https://e.f (under blue, blue)",
      " ",
      "g (under blue, blue)",
      " ",
      "lora:j:1 (under blue, blue)",
      " ",
      "https://k.l (under blue, blue)"
    ])
    assert.deepStrictEqual(wordsIn(text, canvas), [
      "https://a.b www.c.d ",
      "https://e.f (under blue, blue)",
      " g lora:j:1 ",
      "https://k.l (under blue, blue)"
    ])
  })

  it("are code that is also bold or a link in one look, and nothing else in the other", () => {
    const text = "**`a` b** [`c`](d) <i>`e`</i>"
    assert.deepStrictEqual(wordsIn(text), [
      "a (700, code, green)",
      " b (700)",
      " ",
      "c (code, under blue, green)",
      " ",
      "e (italic, code, green)"
    ])
    assert.deepStrictEqual(wordsIn(text, canvas), [
      "a (code, green)",
      " b (700)",
      " ",
      "c (code, green)",
      " ",
      "e (code, green)"
    ])
  })

  it("are not used up by a file in the text", () => {
    const file = `![a](data:image/png;base64,${String.repeat("QUJD", 10_000)})`
    assert.deepStrictEqual(wordsIn(`${file} there`, canvas), [" there"])
  })

  it("have none of the characters that stand for something here", () => {
    assert.deepStrictEqual(wordsIn("a\u{e000}0\u{e001}b\u{e002} <i>c</i>"), ["a0b ", "c (italic)"])
  })
})
