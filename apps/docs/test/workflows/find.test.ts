import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Layer } from "effect"
import { KeyValueStore } from "effect/persistence"
import { AtomRegistry } from "effect/reactivity"
import { Component, Router } from "effect/ui"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { AskForYours, ChooseGpu, ChooseYours } from "../../src/app/Machine.ts"
import type { Recipe } from "../../src/data/Collection.ts"
import { DocsRoute } from "../../src/routes.ts"
import { matches } from "../../src/workflows/Canvas.ts"
import { Surface } from "../../src/workflows/Surface.ts"

const recipe = (id: string, task: Recipe["task"], parts: ReadonlyArray<string> = []): Recipe => ({
  id,
  title: id,
  summary: "",
  task,
  date: "2026-01-31",
  opened: 10,
  bytes: 5e9,
  nodes: 9,
  parts,
  settings: {},
  cost: { load: 1, once: 0, step: 5, steps: 1, memory: 8 },
  picture: { width: 1, height: 1 },
  place: { x: 0, y: 0 },
  kin: []
})
const recipes = [
  recipe("Portrait", "image"),
  recipe("New clothes", "edit"),
  recipe("Same edges", "follow", ["ControlNet", "edge detection"]),
  recipe("Same depth", "follow", ["ControlNet"]),
  recipe("Remove Background: BiRefNet", "separate", ["mask"]),
  recipe("Depth of a room", "separate", ["mask"])
]
const machine = Layer.mergeAll(ChooseGpu.layer, ChooseYours.layer, AskForYours.layer).pipe(
  Layer.provide(KeyValueStore.layerMemory),
  Layer.provideMerge(AtomRegistry.layer)
)
const found = (text: string) =>
  Array.map(
    Array.filter(recipes, (each) => matches(each, text)),
    ({ id }) => id
  )

layer(TestHost.layer(), { buildPerTest: true })("a search among the workflows", (it) => {
  it("also knows what people who know ComfyUI call them", () => {
    assert.deepStrictEqual(found("txt2img"), ["Portrait"])
    assert.deepStrictEqual(found("img2img"), ["New clothes", "Same edges", "Same depth"])
    assert.deepStrictEqual(found("sketch"), ["Same edges"])
    assert.deepStrictEqual(found("sketch depth"), [])
    assert.deepStrictEqual(found("background removal"), ["Remove Background: BiRefNet"])
  })

  it.effect("leads from those that make one thing to those that make another, if only they have it", () =>
    Effect.gen(function* () {
      const router = yield* Layer.build(Router.memory({ routes: DocsRoute, url: "/workflows?find=sketch" }))
      const play = yield* HtmlPlay.make(
        Surface.pipe(Component.provide(Layer.merge(Layer.succeedContext(router), machine))),
        { route: DocsRoute.cases.Workflows.make({ search: { find: "sketch" } }), recipes, own: [] }
      )
      yield* play
        .expect(Locator.className("none-found"))
        .toHaveText("Nothing that makes an image has “sketch”. Show the one that does")
      yield* play.click(HtmlLocator.role("button", { name: "Show the one that does" }))
      // The button is gone, and the keyboard goes on from what it has shown.
      yield* play.expect(HtmlLocator.role("region", { name: "All recipes" })).toBeFocused()
      assert.strictEqual(Context.get(router, Router.Router).location().url, "/workflows?make=anything&find=sketch")
    })
  )
})
