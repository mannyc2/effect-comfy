import { assert, describe, it } from "@effect/vitest"
import { Array, Effect } from "effect"
import { guideText, siteText } from "../../scripts/guides/markdown.ts"
import { readGuide, withTroubles } from "../../scripts/guides/words.ts"
import { Exhibit, type Guide, Turn } from "../../src/guides/Guide.ts"

const source = `---
title: Stop and retry
summary: What happens then.
section: Runs you can rely on
next: again
---

\`Run\` waits.

## Try again

As [before](/guides/again#first).

## What can go wrong

- **It costs twice.** Keep the [id](/reference/client/ComfySchema#PromptId).
`

const made = Effect.gen(function* () {
  const { intro, next, parts, section, summary, title } = yield* readGuide("retry", source)
  const exhibit = Exhibit.cases.Terminal.make({
    turns: [
      Turn.cases.Asked.make({ line: [{ text: "comfy " }, { text: "queue" }], output: [[{ text: "Nothing" }]] }),
      Turn.cases.Opened.make({ file: "nodes.ts", lines: [[{ text: "const a = 1" }]] })
    ]
  })
  const guide: Guide = {
    id: "retry",
    title,
    summary,
    section,
    next,
    intro: { blocks: intro },
    code: {},
    steps: Array.map(parts, (part, index) => {
      const { blocks, troubles } = withTroubles(part.blocks)
      return {
        id: `${index}`,
        title: part.title,
        words: { blocks },
        meant: {},
        ...(troubles.length > 0 && { troubles }),
        ...(index === 0 && { exhibit })
      }
    })
  }
  return guide
})

describe("a guide as Markdown", () => {
  it.effect("has its words, what its commands print, and links to other Markdown", () =>
    Effect.gen(function* () {
      const guide = yield* made
      const other: Guide = { ...guide, id: "again", title: "Again", summary: "Once more." }
      assert.strictEqual(
        guideText(guide, [guide, other]),
        `# Stop and retry

What happens then.

\`Run\` waits.

## Try again

As [before](/guides/again.md#first).

\`\`\`sh
comfy queue
\`\`\`

It prints:

\`\`\`
Nothing
\`\`\`

\`nodes.ts\`:

\`\`\`ts
const a = 1
\`\`\`

## What can go wrong

- **It costs twice.** Keep the [id](/reference/client/ComfySchema.md#PromptId).

## Go on with

- [Again](/guides/again.md): Once more.
`
      )
    })
  )

  it.effect("is in the list of what the site has", () =>
    Effect.gen(function* () {
      const text = siteText([yield* made])
      assert.include(text, "- [Stop and retry](/guides/retry.md): What happens then.")
      assert.include(text, "(/reference.md)")
    })
  )
})
