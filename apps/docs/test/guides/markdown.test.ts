import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, String } from "effect"
import { guideText, siteText } from "../../scripts/guides/markdown.ts"
import { readGuide, withTroubles } from "../../scripts/guides/words.ts"
import { Exhibit, type Guide, Turn } from "../../src/guides/Guide.ts"
import { Beside, type Program } from "../../src/program/Output.ts"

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
      Turn.cases.Opened.make({ file: "nodes.ts", lines: [[{ text: "const a = 1" }]] }),
      Turn.cases.Opened.make({ file: "index.html", lines: [[{ text: "<p>A page</p>" }]] })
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

const program = (name: string, files: Program["files"]): Exhibit =>
  Exhibit.cases.Program.make({
    program: {
      id: name,
      file: `${name}.ts`,
      code: { source: `run(${name})`, lines: [] },
      settings: [],
      outputs: [],
      files
    },
    rows: [],
    lit: []
  })

const codeOf = (name: string, text: string) => Beside.cases.Code.make({ name, code: { source: text, lines: [] } })
/** The program that calls the one of a step. It has the same name in each. */
const caller = (text: string) => codeOf("agent.ts", text)

describe("a guide as Markdown", () => {
  it.effect("has its words, what its commands print, and links to other Markdown", () =>
    Effect.gen(function* () {
      const guide = yield* made
      const other: Guide = { ...guide, id: "again", title: "Again", summary: "Once more." }
      assert.strictEqual(
        guideText(guide, [guide, other]),
        `# Stop and retry

What happens then.

[The page of this guide](/guides/retry) runs its programs, and shows a timeline of each run.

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

\`index.html\`:

\`\`\`html
<p>A page</p>
\`\`\`

## What can go wrong

- **It costs twice.** Keep the [id](/reference/client/ComfySchema.md#PromptId).

## Go on with

- [Again](/guides/again.md): Once more.
`
      )
    })
  )

  it.effect("has each file that its programs need once, and how to run it", () =>
    Effect.gen(function* () {
      const guide = yield* made
      const comfy = Beside.cases.Code.make({ name: "comfy.ts", code: { source: "const Comfy = 1", lines: [] } })
      const sketch = Beside.cases.Picture.make({ name: "sketch.png", href: "/data/files/sketch.png" })
      const step = { words: { blocks: [] }, meant: {} }
      const text = guideText(
        {
          ...guide,
          opening: Exhibit.cases.Result.make({
            command: [{ text: "node b.ts" }],
            printed: [{ text: "made it", isError: false }],
            pictures: [{ name: "b.png", frames: [{ at: 0, href: "/b.png" }] }]
          }),
          steps: [
            { ...step, id: "a", title: "A", exhibit: program("a", [comfy]) },
            { ...step, id: "b", title: "B", exhibit: program("b", [sketch, comfy]) }
          ]
        },
        []
      )
      assert.strictEqual(
        text,
        `# Stop and retry

What happens then.

[The page of this guide](/guides/retry) runs its programs, and shows a timeline of each run.

\`Run\` waits.

A run looks like this:

\`\`\`sh
node b.ts
\`\`\`

It prints:

\`\`\`
made it
\`\`\`

It saves \`b.png\`.

## A

\`a.ts\`:

\`\`\`ts
run(a)
\`\`\`

\`comfy.ts\`:

\`\`\`ts
const Comfy = 1
\`\`\`

## B

\`b.ts\`:

\`\`\`ts
run(b)
\`\`\`

\`sketch.png\` is [this picture](/data/files/sketch.png).
`
      )
    })
  )

  it.effect("has a file again once it has changed, since a reader goes on from the last one", () =>
    Effect.gen(function* () {
      const guide = yield* made
      const step = { words: { blocks: [] }, meant: {} }
      const text = guideText(
        {
          ...guide,
          steps: [
            { ...step, id: "a", title: "A", exhibit: program("a", [caller("ask(1)")]) },
            { ...step, id: "b", title: "B", exhibit: program("b", [caller("ask(4)")]) },
            { ...step, id: "c", title: "C", exhibit: program("c", [caller("ask(4)")]) },
            { ...step, id: "d", title: "D", exhibit: program("d", [caller("ask(1)")]) }
          ]
        },
        []
      )
      const found = Array.map(Array.fromIterable(String.matchAll(text, /ask\(\d\)|## [A-D]/g)), ([each]) => each)
      assert.deepStrictEqual(found, ["## A", "ask(1)", "## B", "ask(4)", "## C", "## D", "ask(1)"])
    })
  )

  it.effect("doesn't repeat a program that the step after it has beside its own", () =>
    Effect.gen(function* () {
      const guide = yield* made
      const step = { words: { blocks: [] }, meant: {} }
      const text = guideText(
        {
          ...guide,
          steps: [
            { ...step, id: "a", title: "A", exhibit: program("a", []) },
            { ...step, id: "b", title: "B", exhibit: program("b", [codeOf("a.ts", "run(a)")]) },
            { ...step, id: "c", title: "C", exhibit: program("c", [codeOf("a.ts", "run(again)")]) }
          ]
        },
        []
      )
      const found = Array.map(Array.fromIterable(String.matchAll(text, /run\(\w+\)/g)), ([each]) => each)
      assert.deepStrictEqual(found, ["run(a)", "run(b)", "run(c)", "run(again)"])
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
