/** By keyboard, each step of a guide leads to its own code, whichever step is the one that is being read. */
import { assert, layer } from "@effect/vitest"
import { NodeFileSystem } from "@effect/platform-node"
import { Array, Effect, FileSystem, Layer, Stream } from "effect"
import { Component } from "effect/ui"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"

import { readGuide } from "../../scripts/guides/words.ts"
import type { Guide } from "../../src/guides/Guide.ts"
import { GuideView } from "../../src/guides/GuideView.ts"
import { ids } from "../../src/guides/ids.ts"
import { PressInPage, RunProgram } from "../../src/program/Programs.ts"
import { placeOf } from "../../src/ui/Prose.ts"

/** What a step has beside it here, to be known again. */
const codeOf = (title: string) => `// ${title}`

/** A guide of the site, each of whose steps has code of its own beside it. */
const guideOf = Effect.fnUntraced(function* (id: string) {
  const fs = yield* FileSystem.FileSystem
  const file = new URL(`../../guides/${id}.md`, import.meta.url)
  const { next, parts, section, summary, title } = yield* readGuide(id, yield* fs.readFileString(file.pathname))
  const guide: Guide = {
    id,
    title,
    summary,
    section,
    next,
    intro: { blocks: [] },
    code: {},
    steps: Array.map(parts, (part) => ({
      id: placeOf(part.title),
      title: part.title,
      words: { blocks: [] },
      meant: {},
      exhibit: {
        _tag: "Samples" as const,
        samples: [{ source: codeOf(part.title), lines: [[{ text: codeOf(part.title) }]] }]
      }
    }))
  }
  return guide
})

const beside = Locator.className("guide-beside")
const button = (name: string) => HtmlLocator.role("button", { name })
/** No program runs here. */
const programs = Layer.merge(
  RunProgram.toLayer(() => Stream.empty),
  PressInPage.toLayer(() => Effect.void)
)

layer(Layer.merge(TestHost.layer(), NodeFileSystem.layer), { buildPerTest: true })("a guide by keyboard", (it) => {
  it.effect.each(Array.map(ids, (id) => [id] as const))("%s: each step leads to its own code, and back", ([id]) =>
    Effect.gen(function* () {
      const guide = yield* guideOf(id)
      assert.isAbove(guide.steps.length, 1)
      const play = yield* HtmlPlay.make(GuideView.pipe(Component.provide(programs)), {
        guide,
        guides: []
      })
      for (const { title } of guide.steps) {
        yield* play.click(button(`Go to the code of ${title}`))
        yield* play.expect(beside).toBeFocused()
        yield* play.expect(Locator.inside(beside, Locator.tag("pre"))).toHaveText(codeOf(title))
        yield* play.click(button("Back to the text"))
        yield* play.expect(HtmlLocator.role("link", { name: title })).toBeFocused()
      }
    })
  )
})
