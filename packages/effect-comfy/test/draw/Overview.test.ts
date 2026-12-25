import { Frame, Layout, Look, Theme, WorkflowGeometry, WorkflowView } from "../../src/draw/index.ts"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Option, Predicate, String } from "effect"
import { Samples } from "../../src/testing/index.ts"
import { drawn, Env, linesOf, measure, nodeOf, textsOf, viewOf } from "./samples.ts"

const { painter } = Look.overview

const arranged = Effect.fnUntraced(function* (view: WorkflowView.WorkflowView, id: string) {
  return painter.arrange(yield* nodeOf(view, id), yield* measure)
})

const sample = viewOf(Samples.txt2imgEditor)

const withTitle = (title: string) => viewOf({ nodes: [{ id: 1, type: "VAEDecode", title }], links: [] })

layer(Env)("the overview", (it) => {
  it.effect("shows the title of a node and the value that tells most of it", () =>
    Effect.gen(function* () {
      const marks = yield* drawn(yield* sample, { look: Look.overview })
      const saying = (id: string) => Array.map(textsOf(marks, id), ({ text }) => text)
      assert.deepStrictEqual(saying("3"), ["KSampler", "20 steps \u{b7} cfg 8"])
      assert.deepStrictEqual(saying("5"), ["Empty Latent Image", "512 \u{d7} 512"])
      assert.deepStrictEqual(saying("8"), ["VAE Decode"])
    })
  )

  it.effect("has a place for the sockets with a link only, evenly down the tile", () =>
    Effect.gen(function* () {
      const { box, inputs, outputs, widgets } = yield* arranged(yield* sample, "3")
      const own = Array.getSomes(inputs)
      assert.deepStrictEqual(
        Array.map(own, ({ x, y }) => [x - box.x, (y - box.y) / box.height]),
        [[0, 0.125], [0, 0.375], [0, 0.625], [0, 0.875]] // prettier-ignore
      )
      assert.isAbove(inputs.length, own.length)
      assert.deepStrictEqual(outputs, [Option.some({ x: box.x + box.width, y: box.y + box.height / 2 })])
      assert.deepStrictEqual(widgets, [])
    })
  )

  it.effect("makes room for a title, and cuts one only when it is very long", () =>
    Effect.gen(function* () {
      const title = "CLIP Text Encode (Positive Prompt)"
      const long = String.repeat(title, 3)
      assert.deepStrictEqual(linesOf(yield* drawn(yield* withTitle(title), { look: Look.overview })), [title])
      const [cut = ""] = linesOf(yield* drawn(yield* withTitle(long), { look: Look.overview }))
      assert.match(cut, /^CLIP Text Encode \(Positive Prompt\).*\u{2026}$/u)
      assert.strictEqual((yield* arranged(yield* withTitle(long), "1")).box.width, 300)
    })
  )

  it.effect("shows a picture whole, below the text", () =>
    Effect.gen(function* () {
      const view = yield* sample
      const [before, after] = [
        yield* arranged(view, "9"),
        yield* arranged(
          WorkflowView.withPictures(view, { "9": { mime: "image/png", data: "AAAA", width: 800, height: 400 } }),
          "9"
        )
      ]
      assert.strictEqual(after.box.width, 170)
      assert.strictEqual(after.box.height, before.box.height + 85)
    })
  )

  it.effect("marks a node that failed, one that is bypassed, and an id", () =>
    Effect.gen(function* () {
      const view = yield* sample
      const { failed, value } = Theme.dark.nodes2
      const fillsOf = Effect.fnUntraced(function* (shown: WorkflowView.WorkflowView) {
        return Array.map(yield* drawn(shown, { look: Look.overview }), ({ paint }) => paint?.fill)
      })
      assert.notInclude(yield* fillsOf(view), failed)
      assert.include(yield* fillsOf(view), value)
      assert.include(yield* fillsOf(WorkflowView.withFailure(view, "3")), failed)
      const bypassed = yield* viewOf({ nodes: [{ id: 1, type: "VAEDecode", mode: 4 }], links: [] })
      // The editor's color for one, as in the other looks.
      assert.include(yield* fillsOf(bypassed), "#6a246a")
      const badge = linesOf(yield* drawn(WorkflowView.withIds(view), { look: Look.overview }))
      assert.isTrue(Array.some(badge, (line) => String.includes(line, "#3")))
    })
  )

  it.effect("draws a Reroute without words", () =>
    Effect.gen(function* () {
      const view = yield* viewOf({ nodes: [{ id: 1, type: "Reroute", title: "here" }], links: [] })
      const marks = yield* drawn(view, { look: Look.overview })
      assert.isFalse(Array.some(marks, (mark) => Predicate.isTagged(mark, "Text")))
    })
  )

  it.effect("has larger text in a picture of the same size", () =>
    Effect.gen(function* () {
      const view = yield* sample
      const scaleOf = (look: Look.Look) =>
        Effect.map(
          WorkflowGeometry.make(view, { look, layout: Layout.tidy, size: Frame.sizes.og }),
          ({ picture }) => picture.scale
        )
      assert.isAbove(yield* scaleOf(Look.overview), 1.4 * (yield* scaleOf(Look.nodes2)))
    })
  )
})
