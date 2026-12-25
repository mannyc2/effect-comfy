/**
 * The card: what it tells of the pictures, where it has them, and what it leaves out.
 */
import type * as Scene from "@effect-diagram/scene/Scene"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Option, Predicate, String } from "effect"
import { Backdrop, Card, Frame, Layout, Look, WorkflowImage, type WorkflowView } from "../../src/draw/index.ts"
import { Samples } from "../../src/testing/index.ts"
import { Recipe } from "../../src/workflow/index.ts"
import { Env, viewOf } from "./samples.ts"

const pictureOf = (width: number, height: number, mime: WorkflowView.Picture["mime"] = "image/png") => ({
  mime,
  data: "AAAA",
  width,
  height
})

const recipe: Recipe.Recipe = {
  prompt: "a red fox at dawn",
  models: ["flux1-dev"],
  loras: [
    { name: "film_grain", strength: 0.8 },
    { name: "film_grain", strength: 0.4 }
  ],
  passes: [
    { steps: 20, cfg: 1, guidance: 3.5, sampler: "euler", scheduler: "simple", denoise: 1 },
    { steps: 8, cfg: 1, guidance: 3.5, sampler: "euler", scheduler: "simple", denoise: 0.30000000000000004 }
  ],
  seed: 42
}

const cardOf = Effect.fnUntraced(function* (options: Partial<Card.Options>, size?: Frame.Size) {
  const view = Card.outline(yield* viewOf(Samples.txt2imgEditor))
  return yield* WorkflowImage.scene(view, {
    frame: Card.frame({ pictures: [pictureOf(832, 1216)], recipe, backdrop: Backdrop.gradient(), ...options }),
    look: Look.overview,
    layout: Layout.tidy,
    size
  })
})

const isImage = (mark: Scene.Mark): mark is Scene.Image => Predicate.isTagged(mark, "Image")

const wordsOf = ({ marks }: Scene.Scene): ReadonlyArray<string> =>
  Array.flatMap(marks, (mark) => (Predicate.isTagged(mark, "Text") ? mark.lines : []))

const imagesOf = ({ marks }: Scene.Scene) => Array.filter(marks, (mark) => isImage(mark))

const sizes = [
  Frame.sizes.og,
  Frame.sizes.square,
  { width: 1080, height: 1920 },
  { width: 1920, height: 1080 },
  undefined
]

layer(Env)("Card", (it) => {
  it.effect.each(sizes)("tells what made the picture, and keeps all of it in the card (%o)", (size) =>
    Effect.gen(function* () {
      const scene = yield* cardOf({}, size)
      const words = Array.join(wordsOf(scene), " ")
      assert.include(words, "a red fox at dawn")
      assert.include(words, "flux1-dev")
      assert.include(words, "film_gr")
      // A narrow card has no room for all of the rest, nor for the whole name.
      if (String.includes(words, "film_grain")) {
        for (const each of ["0.8 \u{2192} 0.4", "20 \u{2192} 8", "1 \u{2192} 0.3", "42"]) {
          assert.include(words, each)
        }
      }
      assert.include(scene.description ?? "", "flux1-dev from the prompt: a red fox at dawn")
      const [picture] = imagesOf(scene)
      assert.isDefined(picture)
      if (picture !== undefined) {
        assert.closeTo(picture.width / picture.height, 832 / 1216, 0.01)
        assert.isAtLeast(Math.min(picture.x, picture.y), 0)
        assert.isAtMost(picture.x + picture.width, scene.width + 0.01)
        assert.isAtMost(picture.y + picture.height, scene.height + 0.01)
      }
    })
  )

  it.effect("says no CFG of 1 beside a guidance, nor a denoise of 1", () =>
    Effect.gen(function* () {
      const words = wordsOf(yield* cardOf({ recipe: { ...recipe, passes: Array.take(recipe.passes, 1) } }))
      assert.notInclude(words, "CFG")
      assert.notInclude(words, "Denoise")
      assert.include(words, "Guidance")
    })
  )

  it.effect("cuts a prompt that is too long between words, and tells that it goes on", () =>
    Effect.gen(function* () {
      const prompt = String.repeat("a fox in the snow, ", 200)
      const words = wordsOf(yield* cardOf({ recipe: { ...recipe, prompt } }, Frame.sizes.og))
      const last = Array.findLast(words, (line) => String.endsWith(line, "\u{2026}"))
      assert.match(
        Option.getOrElse(last, () => ""),
        /(?:a|fox|in|the|snow)\u{2026}$/u
      )
      assert.include(words, "flux1-dev")
    })
  )

  it.effect("has in its description no more of a long prompt, or of many models, than it shows", () =>
    Effect.gen(function* () {
      const prompt = `${String.repeat("a fox in the snow, ", 40)}and a secret`
      const { description } = yield* cardOf({ recipe: { ...recipe, prompt, models: ["one", "two", "three"] } })
      assert.match(description, /with one, two from the prompt: a fox .*\u{2026}$/u)
      assert.isBelow(description.length, 280)
    })
  )

  it.effect("breaks no word in two in a narrow card", () =>
    Effect.gen(function* () {
      const prompt = "a girl is walking in the natural wilderness"
      const words = wordsOf(yield* cardOf({ recipe: { ...recipe, prompt } }, Frame.sizes.square))
      const lines = Array.takeWhile(words, (line) => line !== "flux1-dev")
      assert.strictEqual(Array.join(lines, " "), prompt)
    })
  )

  it.effect("has the sketch under a wide picture that leaves room there", () =>
    Effect.gen(function* () {
      const wide = [pictureOf(1344, 768)] as const
      const [picture] = imagesOf(yield* cardOf({ pictures: wide }, Frame.sizes.og))
      assert.deepStrictEqual([picture?.x, picture?.y], [0, 0])
      const [alone] = imagesOf(yield* cardOf({ pictures: wide, sketch: false }, Frame.sizes.og))
      assert.isAbove(alone?.y ?? 0, 0)
    })
  )

  it.effect("shows up to four pictures, each whole and apart from the others", () =>
    Effect.gen(function* () {
      const one = pictureOf(832, 1216)
      const images = imagesOf(yield* cardOf({ pictures: [one, one, one, one, one] }, Frame.sizes.og))
      assert.lengthOf(images, 4)
      for (const [index, first] of images.entries()) {
        for (const second of Array.drop(images, index + 1)) {
          assert.isTrue(
            first.x + first.width <= second.x ||
              second.x + second.width <= first.x ||
              first.y + first.height <= second.y ||
              second.y + second.height <= first.y
          )
        }
      }
    })
  )

  it.effect("tells the size of several pictures only when all have it", () =>
    Effect.gen(function* () {
      const pair = (other: WorkflowView.Picture) =>
        Effect.map(cardOf({ pictures: [pictureOf(832, 1216), other] }), (scene) => wordsOf(scene))
      assert.include(yield* pair(pictureOf(832, 1216)), "832 \u{d7} 1216")
      assert.notInclude(yield* pair(pictureOf(1024, 1024)), "Size")
    })
  )

  it.effect("says nothing of what is left out, and is only the picture without all of it", () =>
    Effect.gen(function* () {
      const some = yield* cardOf({ recipe: { ...Recipe.empty, models: ["flux1-dev"] }, sketch: false })
      assert.deepStrictEqual(wordsOf(some), ["flux1-dev", "Size", "832 \u{d7} 1216"])
      const none = yield* cardOf({ recipe: Recipe.empty, sketch: false })
      assert.deepStrictEqual(wordsOf(none), [])
      assert.closeTo(none.width / none.height, 832 / 1216, 0.01)
    })
  )

  it.effect("has in its sketch no words, values, notes or groups of the workflow", () =>
    Effect.gen(function* () {
      const view = yield* viewOf({
        nodes: [
          { id: 1, type: "SaveImage", title: "My client", pos: [0, 0], widgets_values: ["secret project"] },
          { id: 2, type: "Note", pos: [0, 300], widgets_values: ["call Ann"] }
        ],
        links: [],
        groups: [{ title: "Drafts", bounding: [0, 0, 500, 500] }]
      })
      const scene = yield* WorkflowImage.scene(Card.outline(view), {
        frame: Card.frame({ pictures: [pictureOf(64, 64)], recipe: Recipe.empty }),
        look: Look.overview,
        layout: Layout.tidy
      })
      assert.deepStrictEqual(wordsOf(scene), [])
      assert.notMatch(scene.description ?? "", /client|Drafts/)
    })
  )

  it.effect("refuses for a PNG a picture that a PNG cannot show", () =>
    Effect.gen(function* () {
      const view = Card.outline(yield* viewOf(Samples.txt2imgEditor))
      const frame = Card.frame({ pictures: [pictureOf(64, 64, "image/webp")], recipe })
      const error = yield* Effect.flip(WorkflowImage.png(view, { frame, look: Look.overview }))
      assert.include(error.message, "Convert the one on the card")
    })
  )
})
