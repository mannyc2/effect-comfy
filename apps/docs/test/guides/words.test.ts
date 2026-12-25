import { assert, describe, it } from "@effect/vitest"
import { Array, Effect } from "effect"

import { allBlocks, inlineCode, linksIn, readGuide, withTroubles } from "../../scripts/guides/words.ts"
import { textOf } from "../../src/ui/Prose.ts"

const about = `---
title: Get started
summary: From nothing to a picture.
section: Start here
next: follow-a-run, when-a-run-fails
---
`
const read = (words: string) => readGuide("one", `${about}\n${words}`)

describe("a guide's text", () => {
  it.effect("is cut at its headings of the second level", () =>
    Effect.gen(function* () {
      const { intro, next, parts, section, title } = yield* read(
        "First words.\n\n## Install *it*\n\nOne.\n\n### Inside\n\nTwo.\n\n## Run it\n\nThree."
      )
      assert.deepStrictEqual(
        [title, section, next],
        ["Get started", "Start here", ["follow-a-run", "when-a-run-fails"]]
      )
      assert.strictEqual(intro.length, 1)
      assert.deepStrictEqual(
        Array.map(parts, (part) => [part.title, part.blocks.length]),
        [
          ["Install it", 3],
          ["Run it", 1]
        ]
      )
    })
  )

  it.effect("needs to say what it is about", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(readGuide("one", "---\ntitle: Only this\n---\n\nWords."))
      assert.strictEqual(error.id, "one")
      const without = yield* Effect.flip(readGuide("one", "Words."))
      assert.strictEqual(without.message, "guides/one.md: it needs a title, a summary, a section and what comes next")
    })
  )

  it.effect("refuses something beside it that there isn't", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(read('::Programme{file="one"}'))
      assert.include(error.problem, "Programme")
    })
  )
})

describe("the troubles of a step", () => {
  it.effect("are a list whose items begin with one", () =>
    Effect.gen(function* () {
      const { parts } = yield* read(
        "## What can go wrong\n\nBefore.\n\n- **It is slow.** Then `Run` waits.\n- **No picture.** Look here.\n\nAfter.\n\n- just\n- a list"
      )
      const { blocks, troubles } = withTroubles(parts[0]?.blocks ?? [])
      const said = Array.map(troubles, ({ problem, words }) =>
        Array.map([problem, words], (each) =>
          Array.map(each.blocks, (block) => ("content" in block ? textOf(block.content) : ""))
        )
      )
      assert.deepStrictEqual(said, [
        [["It is slow"], ["Then Run waits."]],
        [["No picture"], ["Look here."]]
      ])
      assert.strictEqual(blocks.length, 3)
    })
  )
})

describe("what the words have in them", () => {
  const words = `See [the reference](/reference) and **[a guide](/guides/get-started)**.

- One with \`Run\` and [another](https://example.com)

> \`Run\` again, and \`GetQueue\`

| A | B |
| --- | --- |
| \`Interrupt\` | [here](/guides/follow-a-run#hear-all-of-it) |`

  it.effect("is found wherever it is", () =>
    Effect.gen(function* () {
      const { intro } = yield* read(words)
      assert.deepStrictEqual(linksIn(intro), [
        "/reference",
        "/guides/get-started",
        "https://example.com",
        "/guides/follow-a-run#hear-all-of-it"
      ])
      assert.deepStrictEqual(inlineCode(intro), ["Run", "GetQueue", "Interrupt"])
      // Four on their own, and the paragraphs inside of the list and of the quote.
      assert.strictEqual(allBlocks(intro).length, 6)
    })
  )
})
