import { assert, describe, it } from "@effect/vitest"
import { Array, Option, String } from "effect"
import { MarkdownParser } from "effect/ui/html"
import { brief, documentOf, firstSentence, takeOut } from "../../scripts/reference/docs.ts"
import { jsonOf } from "../../src/value/json.ts"
import { textOf } from "../../scripts/reference/markdown/document.ts"
import { link, moduleTexts } from "../../scripts/reference/markdown/pages.ts"
import { beginningOf, screenOf } from "../../scripts/reference/screens.ts"
import type { Export, ModulePage, Sentence } from "../../src/reference/Data.ts"
import { fileOf } from "../../src/reference/peek/known.ts"

const nowhere = (_name: string) => Option.none()
const words = (sentence: Sentence) =>
  Array.join(
    Array.map(sentence, ({ text }) => text),
    ""
  )
const parsed = (text: string) => MarkdownParser.parseMarkdownLenient(text, { islands: {} }).document

const kept = (url: string) => url

const first = (text: string) => words(firstSentence(documentOf(text, (to) => nowhere(to))))
const short = (text: string) => words(brief([{ text }]))

describe("a comment's text", () => {
  it("is written as Markdown that reads the same", () => {
    const texts = [
      "Gives `a` and *b*, or **both**\nin two lines.",
      "A [link](/reference/client/Notes#Note) with `code` and a [`name`](https://effect.website).",
      "Signs: 2 * 3, snake_case, _this_, a <tag>, a \\ and [x](y) as `[x](y)`.",
      "- one\n- two\n  over lines\n- three",
      "1. first\n2. second\n\n   with more\n\n   ```ts\n   const x = 1\n   ```",
      "> said\n> by someone\n\nAnd then:\n\n```ts\nconst a = `b`\n\nconst c = 2\n```",
      "| a | b |\n| --- | :-: |\n| `x\\|y` | 2 |",
      "A code with a tick: `` a`b `` and a fence:\n\n````md\n```ts\n```\n````"
    ]
    for (const text of texts) {
      const document = parsed(text)
      assert.deepStrictEqual(parsed(textOf(document, { link: (to) => kept(to) })), document, text)
    }
  })

  it("has plain text that only looks like Markdown stay plain", () => {
    const document = {
      blocks: [
        { _tag: "Paragraph" as const, content: [{ _tag: "Text" as const, value: "# a *b* _c_ [d](e) <f> `g`" }] }
      ]
    }
    assert.deepStrictEqual(parsed(textOf(document, { link: (to) => kept(to) })), document)
  })

  it("has its headings under that of what it is about", () => {
    assert.strictEqual(
      textOf(parsed("# Why\n\n#### Deep"), { under: 3, link: (to) => kept(to) }),
      "#### Why\n\n###### Deep"
    )
  })

  it("begins with a sentence", () => {
    assert.strictEqual(first("Reads a file, e.g. a PNG. Then more."), "Reads a file, e.g. a PNG.")
    assert.strictEqual(first("Has a `v1.2` in it. More."), "Has a v1.2 in it.")
    assert.strictEqual(first("It gives:\n\n- one"), "It gives.")
  })

  it("is short where there is little room, without a bracket that stays open", () => {
    const long = "and it goes on for a while longer than there is room for in a line of a list of many of them"
    assert.strictEqual(short("A note."), "A note.")
    assert.strictEqual(short(`Puts a note in a file of its own: ${long}, ${long}`), "Puts a note in a file of its own.")
    assert.strictEqual(
      short(`Turns the errors of many servers into those of one server (NoteNotFound becomes 404, ${long}, ${long})`),
      "Turns the errors of many servers into those of one server."
    )
    // A colon in code ends nothing.
    assert.strictEqual(
      words(
        brief([
          { text: "Connects to a host that is served with " },
          { text: 'protocol: "http"', code: true },
          { text: `, ${long}, ${long}` }
        ])
      ),
      `Connects to a host that is served with protocol: "http", ${long}\u{2026}`
    )
  })

  it("leaves what a list says of fields to the fields", () => {
    const document = documentOf("A note has:\n\n- `name`: what it is found by\n- `text`: what it says", (to) =>
      nowhere(to)
    )
    const taken = takeOut(document, ["name", "text"])
    assert.strictEqual(textOf(taken.document, { link: (to) => kept(to) }), "A note has.")
    assert.deepStrictEqual(
      Array.map(Array.fromIterable(taken.found), ([name, each]) => [name, textOf(each, { link: (to) => kept(to) })]),
      [
        ["name", "What it is found by"],
        ["text", "What it says"]
      ]
    )
    // One that is about something else as well stays where it is.
    assert.strictEqual(takeOut(document, ["name"]).found.size, 0)
  })
})

const run: Export = {
  name: "Run",
  kind: "procedure",
  group: "Procedures",
  since: "0.0.1",
  source: { file: "ComfyRpcs.ts", from: 1, to: 2 },
  docs: parsed("Runs a workflow. Then more."),
  examples: [],
  takes: [],
  has: [],
  lists: [],
  users: { gives: [], takes: [], fails: [], needs: [], holds: [] }
}
const module: ModulePage = {
  entry: "client",
  name: "ComfyRpcs",
  from: "effect-comfy",
  since: "0.0.1",
  source: "ComfyRpcs.ts",
  says: [],
  docs: parsed("The procedures."),
  examples: [],
  exports: [run],
  fences: {},
  names: {},
  around: []
}

describe("a module as Markdown", () => {
  it("has a file for each procedure, and lists them", () => {
    const [[address, list] = ["", ""], [apart, text] = ["", ""]] = moduleTexts(module)
    assert.strictEqual(address, "reference/client/ComfyRpcs")
    assert.include(list, "- [`Run`](/reference/client/ComfyRpcs/Run.md): Runs a workflow.\n")
    assert.notInclude(list, "Then more.")
    assert.strictEqual(apart, "reference/client/ComfyRpcs/Run")
    assert.isTrue(String.startsWith(text, "# Run\n"))
    assert.include(text, "Runs a workflow. Then more.")
  })

  it("is one file otherwise", () => {
    const texts = moduleTexts({ ...module, name: "Notes" })
    assert.lengthOf(texts, 1)
    assert.include(texts[0]?.[1] ?? "", "### Run\n")
  })
})

describe("a link", () => {
  it("leads to the Markdown of a page from another's", () => {
    assert.strictEqual(link("/reference/client/Notes#read"), "/reference/client/Notes.md#read")
    assert.strictEqual(link("/reference/errors"), "/reference/errors.md")
    assert.strictEqual(link("/reference/layers?for=Notes"), "/reference/layers.md")
    assert.strictEqual(link("https://effect.website/docs"), "https://effect.website/docs")
    assert.strictEqual(link("/reference/client/ComfyRpcs"), "/reference/client/ComfyRpcs.md")
    assert.strictEqual(link("/reference/client/ComfyRpcs#Run"), "/reference/client/ComfyRpcs/Run.md")
  })

  it("has a file that says what it leads to", () => {
    assert.deepStrictEqual(fileOf("/reference/client/Notes#read"), Option.some("client/Notes"))
    assert.deepStrictEqual(fileOf("/reference/client/Notes"), Option.some("client/Notes"))
    assert.deepStrictEqual(fileOf("https://effect.website/docs/v4/api/effect/Effect#map"), Option.some("effect"))
    assert.isTrue(Option.isNone(fileOf("/reference")))
    assert.isTrue(Option.isNone(fileOf("/reference/errors")))
    assert.isTrue(Option.isNone(fileOf("https://github.com")))
  })
})

describe("what a command prints", () => {
  const id = "5f0c3c1e-8a55-4d7e-9a53-0c6b5f2f6e11"

  it("is JSON as it is, with long ids cut", () => {
    assert.strictEqual(screenOf(jsonOf({ id, count: 1 }, 2)).source, `{\n  "id": "5f0c3c1e\u{2026}",\n  "count": 1\n}`)
  })

  it("is one line for each value of a stream, with those left out that say nothing new", () => {
    const lines = Array.map(["Started", ...Array.replicate("Progress", 7), "Done"], (_tag) => jsonOf({ _tag }))
    assert.strictEqual(
      screenOf(Array.join(lines, "\n")).source,
      `{"_tag":"Started"}\n{"_tag":"Progress"}\n\u{2026}\n{"_tag":"Done"}`
    )
  })

  it("is the outline of what is too long to read", () => {
    const many = Array.makeBy(50, (index) => ({
      index,
      name: `node ${index}`,
      inputs: { a: [index, 0], b: String.repeat("x", 30) }
    }))
    const { lines, source } = screenOf(jsonOf(many, 2))
    assert.isAtMost(lines.length, 24)
    assert.include(source, "\u{2026}")
  })

  it("is words where it isn't JSON", () => {
    assert.strictEqual(
      screenOf("wrote 7 nodes to /home/me/workflow.ts").source,
      "wrote 7 nodes to /home/me/workflow.ts"
    )
  })

  it("shows the beginning of a file", () => {
    const { lines } = beginningOf(`${Array.join(Array.replicate("const a = 1", 80), "\n")}\n`)
    assert.lengthOf(lines, 25)
  })
})
