import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Effect, FileSystem, Layer, Schema } from "effect"
import { KeyValueStore } from "effect/persistence"
import { AtomRegistry } from "effect/reactivity"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { RecallTheme, Theme, themeKey } from "../../src/app/Theme.ts"

/** A page that recalls what was chosen in the last visit. */
const Page = Html.component({
  name: "Page",
  model: Schema.Null,
  message: UiSchema.TaggedEnum({}),
  reads: { theme: Theme }
}).make({
  init: ($) => $.set(null).run(RecallTheme.make().pipe(Command.asNoop)),
  update: {},
  view: (h) => h.p.attr("role", "status").children(h.reads.theme)
})

const opened = Effect.fnUntraced(function* (kept?: string) {
  const store = Layer.effectDiscard(
    Effect.gen(function* () {
      if (kept !== undefined) yield* (yield* KeyValueStore.KeyValueStore).set(themeKey, kept)
    })
  ).pipe(Layer.provideMerge(KeyValueStore.layerMemory), Layer.orDie)
  return yield* HtmlPlay.make(
    Page.pipe(Component.provide(RecallTheme.layer.pipe(Layer.provide(store), Layer.provideMerge(AtomRegistry.layer)))),
    {}
  )
})

const status = HtmlLocator.role("status")

layer(Layer.merge(TestHost.layer(), NodeServices.layer), { buildPerTest: true })("the theme", (it) => {
  it.effect("is the one of the last visit", () =>
    Effect.gen(function* () {
      const play = yield* opened("dark")
      yield* play.expect(status).toHaveText("dark")
    })
  )

  it.effect("is the system's for someone who chose none, or one that there isn't any more", () =>
    Effect.gen(function* () {
      yield* (yield* opened()).expect(status).toHaveText("system")
      yield* (yield* opened("sepia")).expect(status).toHaveText("system")
    })
  )

  it.effect("is read by the page itself, before it is drawn, from the same place", () =>
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem
      assert.include(yield* files.readFileString(`${import.meta.dirname}/../../index.html`), `getItem("${themeKey}")`)
    })
  )
})
