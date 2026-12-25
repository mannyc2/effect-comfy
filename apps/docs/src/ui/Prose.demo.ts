import { Option, Array } from "effect"
import type { Markdown } from "effect/ui/html"
import { code, demo } from "../design/demo.ts"
import { oneOf, to } from "../design/knobs.ts"
import { Prose } from "./Prose.ts"

const document = oneOf("document", ["guide", "table"], { areNames: true })

const text = (value: string): Markdown.Inline => ({ _tag: "Text", value })
const named = (value: string): Markdown.Inline => ({ _tag: "InlineCode", value })
const paragraph = (...content: ReadonlyArray<Markdown.Inline>): Markdown.Block => ({ _tag: "Paragraph", content })
const item = (...content: ReadonlyArray<Markdown.Inline>): Markdown.ListItem => ({
  _tag: "ListItem",
  checked: Option.none(),
  blocks: [paragraph(...content)]
})
const row = (...cells: ReadonlyArray<Markdown.Inline>): Markdown.TableRow => ({
  _tag: "TableRow",
  cells: Array.map(cells, (cell) => ({ _tag: "TableCell", content: [cell] }))
})

const guide: Markdown.Document = {
  blocks: [
    { _tag: "Heading", level: 3, content: [text("When a run fails")] },
    paragraph(
      text("A run ends with a "),
      named("RunError"),
      text(", which says "),
      { _tag: "Strong", content: [text("which node")] },
      text(" failed and why. "),
      { _tag: "Link", url: "/reference/errors", title: Option.none(), content: [text("Every error")] },
      text(" has a tag of its own.")
    ),
    {
      _tag: "List",
      isOrdered: false,
      startNumber: Option.none(),
      items: [item(text("Out of memory: take a smaller picture.")), item(text("A missing file: see what it needs."))]
    }
  ]
}
const table: Markdown.Document = {
  blocks: [
    {
      _tag: "Table",
      alignments: ["None", "None", "None"],
      headerRow: row(text("Layer"), text("Where it runs"), text("What it needs")),
      bodyRows: [
        row(named("layerFetch"), text("Browser, Bun, Node"), text("An address")),
        row(named("layerFake"), text("A test"), text("Nothing"))
      ]
    }
  ]
}

export const ProseDemo = demo<{ readonly document: unknown; readonly code: unknown; readonly views: unknown }>({
  name: "Prose",
  says: "What someone wrote in Markdown, read when the site is built. A name in the text stays in one piece. A table without room for its columns becomes a list, each row on its own.",
  code: code`Prose(h, ${document}, { code: samples })`,
  view: (h, { get }) => Prose(h, get(document) === "guide" ? guide : table),
  states: [{ name: "A table", settings: to(document, "table") }],
  isWide: true,
  props: {
    document: "The blocks, as the build decoded them.",
    code: "Its code blocks as a `Sample` shows them, each by its text.",
    views: "Other looks for some of the blocks, such as headings with a link."
  }
})
