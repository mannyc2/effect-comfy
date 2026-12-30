/** Someone leaves the page of a workflow, and comes back to it with the browser's button. */
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { Heard } from "../../src/run/Heard.ts"
import { button, Browser, nodes, opened, Site } from "./bench.ts"

const { Executing, Queued } = Heard.cases
const layouts = HtmlLocator.role("combobox", { name: "Layout" })
const layout = (name: string) => HtmlLocator.role("option", { name: new RegExp(`^${name}`) })
const code = Locator.className("linked")
const alert = HtmlLocator.role("alert")

layer(Site.layer)((site) => {
  site.layer(Browser, { buildPerTest: true })("a workflow that someone comes back to", (it) => {
    it.effect("has the layout that they picked, and not the one that it comes with", () =>
      Effect.gen(function* () {
        const page = yield* opened({ isSaved: true })
        yield* page.pass(1)
        yield* page.play.expect(layouts).toHaveText(/Tidy/)
        yield* page.play.click(layouts)
        yield* page.play.click(layout("Default"))
        yield* page.leaves
        yield* page.returns
        yield* page.pass(1)
        yield* page.play.expect(layouts).toHaveText(/Default/)
      })
    )

    it.effect("is drawn with the value that they had set, also if they left before that was done", () =>
      Effect.gen(function* () {
        let isSlow = true
        const page = yield* opened({ isSlow: () => isSlow })
        yield* page.play.click("Go to the seed")
        yield* page.play.click("Set the seed")
        yield* page.leaves
        isSlow = false
        yield* page.returns
        yield* page.pass(1)
        yield* page.play.expect(code).toHaveText(/seed: 42/)
      })
    )

    it.effect("isn't drawn again when nothing was on its way", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        yield* page.play.click("Set the seed")
        yield* page.play.expect(code).toHaveText(/seed: 42/)
        const { length } = page.drawn
        yield* page.leaves
        yield* page.returns
        yield* page.pass(1)
        yield* page.play.expect(code).toHaveText(/seed: 42/)
        assert.strictEqual(page.drawn.length, length)
      })
    )

    it.effect("still says that it couldn't be drawn, until they try again", () =>
      Effect.gen(function* () {
        let refuses = true
        const page = yield* opened({ refuses: () => refuses })
        yield* page.play.click("Set the seed")
        yield* page.leaves
        refuses = false
        yield* page.returns
        yield* page.pass(1)
        yield* page.play.expect(alert).toHaveText(/The code and the graph are as they were/)
        assert.strictEqual(page.drawn.length, 1)
        yield* page.play.click(button("Try again"))
        yield* page.play.expect(alert).toBeAbsent()
        yield* page.play.expect(code).toHaveText(/seed: 42/)
      })
    )

    it.effect("doesn't play a run that they never had", () =>
      Effect.gen(function* () {
        const page = yield* opened({ plays: true })
        yield* page.pass(20)
        yield* page.play.click("Set the seed")
        yield* page.leaves
        yield* page.returns
        yield* page.pass(1)
        yield* page.play.expect(button("Pause")).toBeAbsent()
        yield* page.play.click(button("Play"))
        assert.strictEqual(page.plans.length, 1)
      })
    )

    it.effect("doesn't say that it runs on their ComfyUI, nor plays another run in its place", () =>
      Effect.gen(function* () {
        const page = yield* opened({ plays: true, isYours: true })
        yield* page.pass(20)
        yield* page.play.click(button("Run"))
        yield* page.tell(Queued.make({ by: "model" }), Executing.make({ nodeId: nodes.checkpoint, at: 0 }))
        yield* page.play.expect(button("Stop")).toExist()
        yield* page.leaves
        yield* page.returns
        yield* page.pass(1)
        yield* page.play.expect(button("Stop")).toBeAbsent()
        yield* page.play.expect(button("Pause")).toBeAbsent()
        yield* page.play.expect(button("Run")).toExist()
      })
    )
  })
})
