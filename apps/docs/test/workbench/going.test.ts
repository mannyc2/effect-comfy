import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { Locator } from "effect/ui/testing"
import { Heard } from "../../src/run/Heard.ts"
import { button, Browser, nodes, opened, Site } from "./bench.ts"

const { Executing, Queued, Succeeded } = Heard.cases
const begins = [Queued.make({ by: "recipe" }), Executing.make({ nodeId: nodes.checkpoint })]
const prompt = { node: nodes.prompt }
const lit = (what: string) => Locator.attr("data-lit", what)

layer(Site.layer)((site) => {
  site.layer(Browser, { buildPerTest: true })("the camera of the graph", (it) => {
    it.effect("goes to what someone points at in the code once they stay there, and back after that", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        yield* page.point(prompt)
        assert.isTrue(page.has(lit("pointed")))
        assert.deepStrictEqual(page.camera(), yield* page.wholeOf())
        yield* page.play.click("Go to the seed")
        yield* page.point(prompt)
        assert.deepStrictEqual(page.camera(), yield* page.closeTo(nodes.sampler))
        yield* page.pass(0.3)
        assert.deepStrictEqual(page.camera(), yield* page.closeTo(nodes.prompt))
        yield* page.point(null)
        yield* page.pass(0.3)
        assert.deepStrictEqual(page.camera(), yield* page.closeTo(nodes.sampler))
      })
    )

    it.effect("goes there as well once a run is over, and back to what came out of it", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        yield* page.play.click(button("Run"))
        yield* page.tell(...begins, Succeeded.make({}))
        const result = yield* page.closeTo(nodes.save)
        assert.deepStrictEqual(page.camera(), result)
        yield* page.point(prompt)
        yield* page.pass(0.3)
        assert.deepStrictEqual(page.camera(), yield* page.closeTo(nodes.prompt))
        yield* page.point({ node: nodes.sampler })
        yield* page.pass(0.3)
        assert.deepStrictEqual(page.camera(), yield* page.closeTo(nodes.sampler))
        yield* page.point(null)
        yield* page.pass(0.3)
        assert.deepStrictEqual(page.camera(), result)
      })
    )

    it.effect("goes there as well once a run that played by itself is over", () =>
      Effect.gen(function* () {
        const page = yield* opened({ plays: true })
        yield* page.pass(20)
        assert.isTrue(page.bar().isAtEnd)
        yield* page.point(prompt)
        yield* page.pass(0.3)
        assert.deepStrictEqual(page.camera(), yield* page.closeTo(nodes.prompt))
      })
    )

    it.effect("stays on all of the graph while a run plays, wherever someone points", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        yield* page.play.click(button("Run"))
        yield* page.tell(...begins)
        yield* page.point(prompt)
        yield* page.pass(0.5)
        assert.deepStrictEqual(page.camera(), yield* page.wholeOf())
        assert.isTrue(page.has(lit("run")))
      })
    )

    it.effect("goes to where something on the page leads, with the code and the keyboard", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        yield* page.play.click("Go to the seed")
        assert.deepStrictEqual(page.camera(), yield* page.closeTo(nodes.sampler))
        assert.deepStrictEqual(page.scrolled, [`[data-statement="${nodes.sampler}"]`])
        assert.deepStrictEqual(page.focused, [`[data-statement="${nodes.sampler}"] > .statement-end`])
        yield* page.play.expect(Locator.className("statement-card")).toExist()
        assert.isTrue(page.has(lit("chosen")))

        yield* page.play.click("Go to the prompt")
        assert.deepStrictEqual(page.camera(), yield* page.closeTo(nodes.prompt))
        assert.lengthOf(page.scrolled, 2)
      })
    )

    it.effect("stays there when the page hears only then of what someone pointed at before", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        yield* page.play.click("Go to the seed")
        yield* page.point(prompt, "")
        yield* page.pass(0.5)
        assert.deepStrictEqual(page.camera(), yield* page.closeTo(nodes.sampler))
        assert.isTrue(page.has(lit("chosen")))
      })
    )

    it.effect("goes there during a run too, which goes on, and Escape leads back to it", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        yield* page.play.click(button("Run"))
        yield* page.tell(...begins)
        yield* page.play.click("Go to the seed")
        yield* page.tell(Executing.make({ nodeId: nodes.sampler }))
        assert.deepStrictEqual(page.camera(), yield* page.closeTo(nodes.sampler))
        assert.strictEqual(page.stopped(), 0)
        assert.isTrue(page.has(lit("chosen")))
        yield* page.play.keydown(Locator.className("viewer"), "Escape")
        assert.deepStrictEqual(page.camera(), yield* page.wholeOf())
        assert.isTrue(page.has(lit("run")))
      })
    )

    it.effect("is not taken away from there by a run that plays by itself", () =>
      Effect.gen(function* () {
        const page = yield* opened({ plays: true })
        yield* page.pass(0.3)
        yield* page.play.click("Go to the seed")
        yield* page.pass(20)
        assert.isTrue(page.bar().isAtEnd)
        assert.deepStrictEqual(page.camera(), yield* page.closeTo(nodes.sampler))
      })
    )

    it.effect("goes to a node that someone presses in the graph, and closer and further with the buttons", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        const whole = yield* page.wholeOf()
        const [, , width = 0] = whole
        yield* page.play.click(button("KSampler"))
        assert.deepStrictEqual(page.camera(), yield* page.closeTo(nodes.sampler))
        yield* page.play.click(button("Show all of it"))
        assert.deepStrictEqual(page.camera(), whole)
        yield* page.play.click(button("Zoom in"))
        assert.approximately(page.camera()[2] ?? 0, width / 1.5, 1)
        yield* page.play.click(button("Zoom out"))
        assert.approximately(page.camera()[2] ?? 0, width, 1)
        yield* page.play.click(button("Zoom in"))
        yield* page.play.click(button("Show all of it"))
        assert.deepStrictEqual(page.camera(), whole)
      })
    )
  })
})
