import { assert, layer } from "@effect/vitest"
import { Array, Effect, Option, Schema } from "effect"
import { HtmlLocator, TestFiles } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { EditorWorkflow } from "effect-comfy/workflow"
import { layouts } from "../../src/data/layouts.ts"
import { Heard } from "../../src/run/Heard.ts"
import { jsonOf } from "../../src/value/json.ts"
import { button, Browser, nodes, opened, Site } from "./bench.ts"

const menu = HtmlLocator.role("combobox", { name: "Layout" })
const option = (name: string) => HtmlLocator.role("option", { name: new RegExp(`^${name}`) })
const inMenu = (locator: Locator.Locator) => Locator.inside(HtmlLocator.role("listbox", { name: "Layout" }), locator)
const travel = Locator.className("travel")
const news = Locator.className("controls-news")

type Page = Effect.Success<ReturnType<typeof opened>>
const pick = (page: Page, name: string) => Effect.andThen(page.play.click(menu), page.play.click(option(name)))

layer(Site.layer)((site) => {
  site.layer(Browser, { buildPerTest: true })("the layouts of the graph", (it) => {
    it.effect("are five by name, and each is drawn once someone picks it", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        yield* page.play.expect(menu).toHaveText("Tidy")
        for (const { label, value } of Array.drop(layouts, 1)) {
          yield* pick(page, label)
          yield* page.play.expect(menu).toHaveText(label)
          yield* page.play.expect(travel).toExist()
          assert.deepStrictEqual(page.camera(), yield* page.wholeOf(value))
          yield* page.arrive
          yield* page.play.expect(travel).toHaveCount(0)
        }
        assert.deepStrictEqual(page.drawn, ["steps", "rows", "cards", "saved"])
      })
    )

    it.effect("are in a menu that says what it is for, with what each does", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        yield* page.play.click(menu)
        yield* page.play.expect(inMenu(Locator.className("choice-title"))).toHaveText("Layout")
        yield* page.play.expect(inMenu(HtmlLocator.role("option"))).toHaveCount(layouts.length)
        yield* page.play.expect(inMenu(Locator.className("layout-art"))).toHaveCount(layouts.length)
        yield* page.play.expect(option("Default")).toHaveText(/As ComfyUI opens it/)
      })
    )

    it.effect("keep what they put where, and what they left out, when a value is another", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        const wires = Locator.className("wire-casing")
        yield* pick(page, "Cards")
        yield* page.arrive
        yield* page.play.click("Go to the seed")
        // The names at both ends stand for the wires.
        yield* page.play.expect(wires).toHaveCount(0)
        yield* page.play.click("Set the seed")
        assert.deepStrictEqual(page.drawn, ["cards", "cards"])
        yield* page.play.expect(wires).toHaveCount(0)
        yield* page.play.expect(travel).toHaveCount(0)
        yield* page.play.click(button("Show all of it"))
        assert.deepStrictEqual(page.camera(), yield* page.wholeOf("cards"))
      })
    )

    it.effect("wait for the camera to have all of the graph when someone is close to a node", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        yield* page.play.click("Go to the seed")
        yield* pick(page, "Steps")
        assert.deepStrictEqual(page.camera(), yield* page.wholeOf())
        yield* page.play.expect(news).toHaveText("Arranging nodes")
        assert.isEmpty(page.drawn)
        yield* page.play.expect(travel).toHaveCount(0)
        yield* page.pass(0.4)
        assert.isEmpty(page.drawn)
        yield* page.pass(0.2)
        assert.deepStrictEqual(page.drawn, ["steps"])
        yield* page.play.expect(travel).toExist()
        yield* page.play.expect(news).toHaveText("")
        assert.deepStrictEqual(page.camera(), yield* page.wholeOf("steps"))
        yield* page.arrive
        assert.deepStrictEqual(page.camera(), yield* page.wholeOf("steps"))
      })
    )

    it.effect("wait for that as well when the camera is on what a run made, or where someone moved it", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        yield* page.play.click(button("Run"))
        yield* page.tell(Heard.cases.Executing.make({ nodeId: nodes.checkpoint }), Heard.cases.Succeeded.make({}))
        yield* pick(page, "Cards")
        assert.isEmpty(page.drawn)
        assert.deepStrictEqual(page.camera(), yield* page.wholeOf())
        yield* page.pass(0.6)
        yield* page.arrive
        assert.deepStrictEqual(page.camera(), yield* page.wholeOf("cards"))
        yield* page.play.click(button("Zoom in"))
        yield* pick(page, "Rows")
        assert.deepStrictEqual(page.drawn, ["cards"])
        yield* page.pass(0.6)
        assert.deepStrictEqual(page.drawn, ["cards", "rows"])
      })
    )

    it.effect("end with the last one that someone picked, however quickly they change their mind", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        yield* page.play.click("Go to the seed")
        yield* pick(page, "Steps")
        yield* page.pass(0.2)
        yield* pick(page, "Rows")
        yield* page.pass(1)
        assert.deepStrictEqual(page.drawn, ["rows"])
        assert.deepStrictEqual(page.camera(), yield* page.wholeOf("rows"))
        yield* page.arrive

        // Back at the one that it is drawn in, there is nothing to do.
        yield* page.play.click("Go to the seed")
        yield* pick(page, "Steps")
        yield* pick(page, "Rows")
        yield* page.pass(1)
        assert.deepStrictEqual(page.drawn, ["rows"])
        yield* page.play.expect(travel).toHaveCount(0)
        yield* page.play.expect(news).toHaveText("")
      })
    )

    it.effect("change while a run goes on, which has the camera all the time", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        yield* page.play.click(button("Run"))
        yield* page.tell(Heard.cases.Executing.make({ nodeId: nodes.checkpoint }))
        yield* pick(page, "Steps")
        yield* page.arrive
        assert.strictEqual(page.stopped(), 0)
        assert.deepStrictEqual(page.camera(), yield* page.wholeOf("steps"))
        yield* page.tell(Heard.cases.Executing.make({ nodeId: nodes.sampler }))
        assert.strictEqual(page.bar().node, "KSampler")
        assert.isTrue(page.has(Locator.attr("data-lit", "run")))
      })
    )

    it.effect("stay as they are when one can't be found, and can be tried again", () =>
      Effect.gen(function* () {
        let refuses = true
        const page = yield* opened({ refuses: () => refuses })
        yield* pick(page, "Steps")
        yield* page.play.expect(menu).toHaveText("Tidy")
        yield* page.play.expect(HtmlLocator.role("alert")).toHaveText(/The code and the graph are as they were/)
        assert.deepStrictEqual(page.camera(), yield* page.wholeOf())
        refuses = false
        yield* pick(page, "Steps")
        yield* page.play.expect(menu).toHaveText("Steps")
        yield* page.play.expect(HtmlLocator.role("alert")).toHaveCount(0)
      })
    )

    it.effect("put a workflow in order that comes as it was saved, and have that one as Default", () =>
      Effect.gen(function* () {
        const page = yield* opened({ isSaved: true })
        yield* page.play.expect(menu).toHaveText("Default")
        yield* page.pass(0.3)
        yield* page.play.expect(menu).toHaveText("Tidy")
        assert.deepStrictEqual(page.drawn, ["tidy"])
        yield* page.arrive
        yield* pick(page, "Default")
        assert.deepStrictEqual(page.camera(), yield* page.wholeOf("saved"))
        assert.deepStrictEqual(page.drawn, ["tidy"])
      })
    )

    it.effect("go with the file that someone downloads", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        yield* pick(page, "Steps")
        yield* page.arrive
        yield* page.play.click(button("Download"))
        yield* page.play.click("Set the seed")
        yield* page.play.click(button("Download"))
        const [first, file] = yield* TestFiles.downloads
        assert.strictEqual(first?.name, "fox steps.json")
        assert.strictEqual(file?.name, "fox changed.json")
        const text = yield* Effect.promise(() => file?.text() ?? Promise.resolve(""))
        const { nodes: all } = yield* Schema.decodeEffect(Schema.fromJsonString(EditorWorkflow.EditorWorkflow))(text)
        const sampler = Array.findFirst(all, ({ type }) => type === "KSampler")
        assert.include(jsonOf(Option.getOrThrow(sampler).widgets_values), "42")
        yield* page.play.expect(news).toHaveText("")
      })
    )
  })
})
