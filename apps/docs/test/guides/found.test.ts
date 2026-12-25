import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Record } from "effect"

import { entriesOf } from "../../scripts/guides/found.ts"
import { readGuide, withTroubles } from "../../scripts/guides/words.ts"
import type { Guide } from "../../src/guides/Guide.ts"

const source = `---
title: Stop and retry
summary: What happens then.
section: Runs you can rely on
next: ""
---

## Try again

\`Run\` waits. It has the same id.

## What happens when

| A | B |
| --- | --- |
| \`Run\` | c |

## What can go wrong

- **It costs twice.** Keep the \`promptId\`. Always.
- **It is gone.** Look.
`

describe("what the search finds of a guide", () => {
  it.effect("is the guide, its steps by what they say first, and each trouble as a result of its own", () =>
    Effect.gen(function* () {
      const { parts, section, summary, title } = yield* readGuide("again", source)
      const guide: Guide = {
        id: "again",
        title,
        summary,
        section,
        intro: { blocks: [] },
        steps: Array.map(parts, (part, index) => {
          const { blocks, troubles } = withTroubles(part.blocks)
          return { id: `step-${index}`, title: part.title, words: { blocks }, troubles, meant: Record.empty() }
        }),
        code: {},
        next: []
      }
      assert.deepStrictEqual(entriesOf(guide), [
        { title: "Stop and retry", section: "", href: "/guides/again", says: "What happens then.", isWhole: true },
        {
          title: "Try again",
          section: "Stop and retry",
          href: "/guides/again#step-0",
          words: "Run",
          says: "Run waits."
        },
        { title: "What happens when", section: "Stop and retry", href: "/guides/again#step-1", words: "Run" },
        {
          title: "It costs twice",
          section: "Stop and retry",
          href: "/guides/again#step-2",
          words: "promptId",
          says: "Keep the promptId."
        },
        { title: "It is gone", section: "Stop and retry", href: "/guides/again#step-2", words: "", says: "Look." }
      ])
    })
  )
})
