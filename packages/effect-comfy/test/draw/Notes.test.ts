import { Look, Theme, WorkflowImage } from "../../src/draw/index.ts"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Predicate, String } from "effect"
import { Env, linesOf, viewOf } from "./samples.ts"

// What a look draws of a note of one of the two kinds.
const noteIn = Effect.fnUntraced(function* (look: Look.Look, type: "Note" | "MarkdownNote", text: string) {
  const view = yield* viewOf({ nodes: [{ id: 1, type, size: [420, 320], widgets_values: [text] }] })
  return (yield* WorkflowImage.scene(view, { look })).marks
})

// The words of a Markdown note, each with its color.
const wordsOf = (look: Look.Look, text: string) =>
  Effect.map(noteIn(look, "MarkdownNote", text), (marks) =>
    Array.flatMap(marks, (mark) =>
      Predicate.isTagged(mark, "Text")
        ? Array.map(
            Array.filter(linesOf([mark]), (line) => line !== "Markdown Note"),
            (line) => [line, `${mark.paint?.fill}`]
          )
        : []
    )
  )

const { icon: linkColor, value: color } = Theme.dark.nodes2

const million = 1_000_000

// Each of them took from ten seconds to minutes, or more than the stack holds.
const huge = [
  ["a word", "Note", String.repeat("a", million)],
  ["emoji", "Note", String.repeat("\u{1f600}", million)],
  ["a word in Markdown", "MarkdownNote", String.repeat("a", million)],
  ["words in Markdown", "MarkdownNote", String.repeat("word ", million)],
  ["a line of code", "MarkdownNote", `\`\`\`\n${String.repeat("a", million)}\n\`\`\``],
  ["lines of code", "MarkdownNote", `\`\`\`\n${String.repeat("a\n", million)}\`\`\``],
  ["the rows of a table", "MarkdownNote", `|a|b|\n|-|-|\n${String.repeat("|a|b|\n", million)}`],
  ["tags that do not end", "MarkdownNote", String.repeat('<a "', million)],
  ["comments that do not end", "MarkdownNote", `a ${String.repeat("<!--", million)}`],
  ["targets that do not end", "MarkdownNote", String.repeat("[a](a:", million)],
  ["spaces before a task", "MarkdownNote", `a\n-${String.repeat(" ", million)}[ ] a`],
  ["quotes in quotes", "MarkdownNote", `${String.repeat(">", million)} a`],
  [
    "lists in lists",
    "MarkdownNote",
    Array.join(
      Array.makeBy(1000, (depth) => `${String.repeat("  ", depth)}- a`),
      "\n"
    )
  ]
] as const

layer(Env)("a note", (it) => {
  it.effect("sets the Markdown of a note, without its marks", () =>
    Effect.gen(function* () {
      const text =
        "# Models\n\n- [a checkpoint](https://example.com/a) in **models**, *not* loras\n\n| file | size |\n| --- | --- |\n| a | 2 GB |"
      for (const look of [Look.classic, Look.nodes2]) {
        const marks = yield* noteIn(look, "MarkdownNote", text)
        const written = Array.join(linesOf(marks), " ")
        for (const part of ["Models", "a checkpoint", "models", "file", "2 GB"]) {
          assert.include(written, part)
        }
        assert.notMatch(written, /[#*|]|https/)
        const styles = Array.flatMap(marks, (mark) =>
          Predicate.isTagged(mark, "Text") ? Array.map(mark.lines, (line) => [line, mark.font.style ?? "normal"]) : []
        )
        assert.deepInclude(styles, ["not", "italic"])
        assert.deepInclude(styles, ["models", "normal"])
      }
    })
  )

  it.effect("breaks a line of code that is too long for a note, but not in Nodes 2.0, where it scrolls", () =>
    Effect.gen(function* () {
      const [branch, file] = ["\u{2514}\u{2500}\u{2500}", "a_model_with_quite_a_long_name.safetensors"]
      const view = yield* viewOf({
        nodes: [
          { id: 1, type: "MarkdownNote", size: [310, 200], widgets_values: [`\`\`\`\nvae/\n${branch} ${file}\n\`\`\``] }
        ]
      })
      const linesIn = (look: Look.Look) =>
        Effect.map(WorkflowImage.scene(view, { look }), (scene) =>
          Array.filter(linesOf(scene.marks), (line) => line !== "" && line !== "Markdown Note")
        )
      assert.deepStrictEqual(yield* linesIn(Look.classic), ["vae/", `${branch} `, file])
      assert.deepStrictEqual(yield* linesIn(Look.nodes2), ["vae/", `${branch} ${file}`])
    })
  )

  it.effect("shows a picture as its words in Nodes 2.0, on a line of their own, and not at all in the other look", () =>
    Effect.gen(function* () {
      const text = `![A cat](data:image/png;base64,${String.repeat("QUJD", 200)}) and [a file](data:text/plain,hello)`
      assert.deepStrictEqual(yield* wordsOf(Look.classic, text), [["and a file", color]])
      assert.deepStrictEqual(yield* wordsOf(Look.nodes2, text), [
        ["A cat", color],
        ["and ", color],
        ["a file", linkColor]
      ])
    })
  )

  it.effect("reads what only GitHub's Markdown has in Nodes 2.0, and shows it as typed in the other look", () =>
    Effect.gen(function* () {
      const text = "- [x] done\n- [ ] not done\n\nhttps://example.com"
      assert.deepStrictEqual(yield* wordsOf(Look.classic, text), [
        ["[x] done", color],
        ["[ ] not done", color],
        ["https://example.com", color]
      ])
      assert.deepStrictEqual(yield* wordsOf(Look.nodes2, text), [
        ["done", color],
        ["not done", color],
        ["https://example.com", linkColor]
      ])
    })
  )

  for (const [what, type, text] of huge) {
    it.effect(`draws what can be seen of ${what} without end`, () =>
      Effect.gen(function* () {
        for (const look of [Look.classic, Look.nodes2]) {
          const marks = yield* noteIn(look, type, text)
          // Its title, and at least one line of its text.
          assert.isAbove(linesOf(marks).length, 1)
          assert.isBelow(marks.length, 200)
        }
      })
    )
  }
})
