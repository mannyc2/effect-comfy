import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { Heard, RunBroke } from "../../src/run/Heard.ts"
import { button, Browser, nodes, opened, playhead, Site } from "./bench.ts"

const { Executed, Executing, Progress, Queued, Succeeded } = Heard.cases

const begins = [Queued.make({ by: "recipe" }), Executing.make({ nodeId: nodes.checkpoint })]
const samples = (value: number) => Progress.make({ nodeId: nodes.sampler, value, max: 20 })
const made = "/made.png"
const ends = [
  Executing.make({ nodeId: nodes.decode }),
  Executing.make({ nodeId: nodes.save }),
  Executed.make({ nodeId: nodes.save, href: made, file: { name: "ComfyUI_00001_.png", href: made } }),
  Succeeded.make({})
]
const aloud = Locator.className("aloud")
const outOfMemory = new RunBroke({
  nodeId: nodes.sampler,
  type: "torch.OutOfMemoryError",
  message: "Allocation on device"
})

layer(Site.layer)((site) => {
  site.layer(Browser, { buildPerTest: true })("a run on the page", (it) => {
    it.effect(
      "shows the node that works, with all of the graph, and in the end what came out of it from up close",
      () =>
        Effect.gen(function* () {
          const page = yield* opened()
          yield* page.play.click("Go to the prompt")
          yield* page.play.click(button("Run"))
          assert.lengthOf(page.plans, 1)
          assert.deepStrictEqual(page.plans[0]?.from, { over: 0, step: 0 })
          assert.deepStrictEqual(page.camera(), yield* page.wholeOf())
          assert.strictEqual(page.bar().node, "Getting ready")

          yield* page.tell(...begins)
          assert.strictEqual(page.bar().node, "Load Checkpoint")
          yield* page.tell(Executing.make({ nodeId: nodes.sampler }), samples(10))
          assert.strictEqual(page.bar().node, "KSampler")
          assert.isTrue(page.at() > 0.2 && page.at() < 0.9, `${page.at()}`)

          yield* page.tell(...ends)
          assert.isTrue(page.bar().isAtEnd)
          assert.deepStrictEqual(page.camera(), yield* page.closeTo(nodes.save))
          yield* page.play.expect(aloud).toHaveText("Done")
          yield* page.play.expect(Locator.attr("src", made)).toExist()
        })
    )

    it.effect("has a playhead that glides within the step it is at, and never past what is done", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        yield* page.play.click(button("Run"))
        yield* page.tell(...begins, samples(5))
        const before = page.at()
        yield* page.pass(3)
        const after = page.at()
        assert.isAbove(after, before)
        yield* page.pass(3)
        assert.strictEqual(page.at(), after)
        yield* page.tell(samples(6))
        assert.isAtLeast(page.at(), after)
      })
    )

    it.effect("can be moved on while it goes on: it runs from there once someone lets go", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        yield* page.play.click(button("Run"))
        yield* page.tell(...begins)
        yield* page.drag(0.3, 0.5)
        assert.strictEqual(page.stopped(), 1)
        assert.lengthOf(page.plans, 1)
        assert.approximately(page.at(), 0.5, 0.02)
        // While someone holds it, no time passes.
        yield* page.pass(1)
        assert.approximately(page.at(), 0.5, 0.02)

        yield* page.letGo
        assert.lengthOf(page.plans, 2)
        const from = page.plans[1]?.from
        assert.strictEqual(page.plans[1]?.recording.spans[from?.over ?? -1]?.node, nodes.sampler)
        assert.isAbove(from?.step ?? 0, 0)

        // The run tells of its start once more, which is over for someone who went on from the middle.
        const at = page.at()
        yield* page.tell(...begins, samples(1))
        assert.isAtLeast(page.at(), at)
        assert.strictEqual(page.bar().node, "KSampler")
        yield* page.tell(samples(19))
        assert.isAbove(page.at(), at)
        yield* page.tell(...ends)
        assert.isTrue(page.bar().isAtEnd)
      })
    )

    it.effect("can be moved back while it goes on", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        yield* page.play.click(button("Run"))
        yield* page.tell(...begins, samples(18))
        yield* page.play.keydown(playhead, "Home")
        assert.lengthOf(page.plans, 2)
        assert.deepStrictEqual(page.plans[1]?.from, { over: 0, step: 0 })
        assert.strictEqual(page.at(), 0)
        assert.deepStrictEqual(page.camera(), yield* page.wholeOf())
      })
    )

    it.effect("stands still while it is paused, and goes on from there", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        yield* page.play.click(button("Run"))
        yield* page.tell(...begins, samples(10))
        yield* page.play.click(button("Pause"))
        assert.strictEqual(page.stopped(), 1)
        const at = page.at()
        yield* page.pass(1)
        assert.strictEqual(page.at(), at)
        assert.strictEqual(page.bar().node, "KSampler")

        yield* page.play.click(button("Play"))
        assert.lengthOf(page.plans, 2)
        assert.strictEqual(page.plans[1]?.from.step, 10)
        assert.isAtLeast(page.at(), at)
      })
    )

    it.effect("plays again once it is through, without another run, and stops at the end", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        yield* page.play.click(button("Run"))
        yield* page.tell(...begins, samples(20), ...ends)
        yield* page.play.click(button("Play"))
        assert.isBelow(page.at(), 0.1)
        yield* page.pass(1)
        const at = page.at()
        assert.isAbove(at, 0.1)
        yield* page.play.click(button("Pause"))
        yield* page.pass(1)
        assert.strictEqual(page.at(), at)
        yield* page.play.click(button("Play"))
        yield* page.pass(20)
        assert.isTrue(page.bar().isAtEnd)
        assert.isTrue(page.has(button("Play")))
        assert.lengthOf(page.plans, 1)
        assert.deepStrictEqual(page.camera(), yield* page.closeTo(nodes.save))
      })
    )

    it.effect("can be looked through afterwards, forward and back, and stays where someone leaves it", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        yield* page.play.click(button("Run"))
        yield* page.tell(...begins, samples(20), ...ends)
        yield* page.drag(0.5)
        yield* page.letGo
        assert.approximately(page.at(), 0.5, 0.02)
        assert.strictEqual(page.bar().node, "KSampler")
        assert.deepStrictEqual(page.camera(), yield* page.wholeOf())
        yield* page.pass(1)
        assert.approximately(page.at(), 0.5, 0.02)
        yield* page.play.keydown(playhead, "ArrowLeft")
        assert.isBelow(page.at(), 0.5)
        yield* page.play.keydown(playhead, "End")
        assert.isTrue(page.bar().isAtEnd)
        assert.lengthOf(page.plans, 1)
      })
    )

    it.effect("plays the one that made its own picture as soon as the page is up, which can be moved as well", () =>
      Effect.gen(function* () {
        const page = yield* opened({ plays: true })
        yield* page.pass(0.5)
        assert.isTrue(page.has(button("Pause")))
        assert.isTrue(page.at() > 0 && page.at() < 0.5, `${page.at()}`)
        yield* page.drag(0.8)
        yield* page.pass(0.5)
        assert.approximately(page.at(), 0.8, 0.02)
        yield* page.letGo
        yield* page.pass(0.2)
        assert.isAbove(page.at(), 0.8)
        yield* page.drag(0.1)
        yield* page.letGo
        assert.isTrue(page.has(button("Pause")))
        yield* page.pass(20)
        assert.isTrue(page.bar().isAtEnd)
        assert.isEmpty(page.plans)
      })
    )

    it.effect("can be looked through before the first one, and has to run once a value is another", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        yield* page.drag(0.5)
        yield* page.letGo
        yield* page.play.click(button("Play"))
        yield* page.pass(0.3)
        assert.isAbove(page.at(), 0.5)
        assert.isEmpty(page.plans)

        yield* page.play.click("Set the seed")
        yield* page.drag(0.5)
        yield* page.letGo
        assert.isEmpty(page.plans)
        yield* page.play.click(button("Play"))
        assert.lengthOf(page.plans, 1)
        assert.isAbove(page.plans[0]?.from.over ?? 0, 0)
      })
    )

    it.effect("says why it broke at the node that raised, and starts at the start after that", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        const alert = HtmlLocator.role("alert")
        yield* page.play.click(button("Run"))
        yield* page.tell(...begins, Executing.make({ nodeId: nodes.sampler }))
        yield* page.breaks(outOfMemory)
        yield* page.play.expect(alert).toHaveText(/Allocation on device/)
        assert.strictEqual(page.bar().node, "KSampler")

        // Before that node nothing was wrong yet.
        yield* page.play.keydown(playhead, "Home")
        assert.isFalse(page.has(alert))
        assert.strictEqual(page.bar().node, "Load Checkpoint")
        yield* page.play.click(button("Play"))
        assert.lengthOf(page.plans, 2)
        yield* page.tell(...begins, Executing.make({ nodeId: nodes.sampler }))
        yield* page.breaks(outOfMemory)
        yield* page.play.click(button("Play"))
        assert.deepStrictEqual(page.plans[2]?.from, { over: 0, step: 0 })
        assert.isFalse(page.has(alert))
      })
    )

    it.effect("breaks at the node that raised, also for someone who had moved on past it", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        yield* page.play.click(button("Run"))
        yield* page.tell(...begins)
        yield* page.drag(0.99)
        yield* page.letGo
        yield* page.breaks(outOfMemory)
        assert.strictEqual(page.bar().node, "KSampler")
        yield* page.play.expect(HtmlLocator.role("alert")).toHaveText(/Allocation on device/)
      })
    )

    it.effect("ends when someone stops it, sets a value or takes another card", () =>
      Effect.gen(function* () {
        const page = yield* opened()
        const enders = [
          page.play.click(button("Stop")),
          page.play.click("Set the seed"),
          Effect.andThen(
            page.play.click(HtmlLocator.role("combobox", { name: "Graphics card" })),
            page.play.click(HtmlLocator.role("option", { name: /^RTX 4090/ }))
          )
        ]
        for (const [index, end] of enders.entries()) {
          yield* page.play.click(button("Run"))
          yield* page.tell(...begins)
          yield* end
          assert.strictEqual(page.stopped(), index + 1)
          assert.isTrue(page.has(button("Play")))
          assert.isTrue(page.bar().isAtEnd)
        }
        yield* page.play.expect(HtmlLocator.role("combobox", { name: "Graphics card" })).toHaveText("RTX 4090")
      })
    )

    it.effect("can only be stopped where it goes on in someone's own ComfyUI, and be looked through afterwards", () =>
      Effect.gen(function* () {
        const page = yield* opened({ isYours: true })
        yield* page.play.click(button("Run"))
        assert.strictEqual(page.plans[0]?.at, "http://127.0.0.1:8188")
        assert.strictEqual(page.bar().node, "In the queue")
        yield* page.tell(Queued.make({ by: "model" }), Executing.make({ nodeId: nodes.checkpoint, at: 0 }))
        yield* page.play.expect(playhead).toBeDisabled()
        assert.isFalse(page.has(button("Pause")))
        yield* page.play.click(button("Stop the run"))
        assert.strictEqual(page.stopped(), 1)

        yield* page.play.click(button("Run"))
        yield* page.tell(
          Queued.make({ by: "model" }),
          Executing.make({ nodeId: nodes.checkpoint, at: 0 }),
          Executing.make({ nodeId: nodes.sampler, at: 1 }),
          Progress.make({ nodeId: nodes.sampler, value: 20, max: 20, at: 4 }),
          Executing.make({ nodeId: nodes.save, at: 5 }),
          Succeeded.make({ at: 6 })
        )
        yield* page.play.expect(aloud).toHaveText("Done in 6 seconds")
        yield* page.drag(0.5)
        yield* page.letGo
        assert.strictEqual(page.bar().node, "KSampler")
        assert.lengthOf(page.plans, 2)
      })
    )
  })
})
