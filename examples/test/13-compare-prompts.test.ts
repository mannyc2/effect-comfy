import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Effect, FileSystem, Formatter, Layer, Predicate, Ref, Result, Stream, String } from "effect"
import { DecisionModel, LanguageModel, Model } from "effect/ai"
import { Base64 } from "effect/encoding"
import { Compare } from "effect-comfy/eval"
import { FakeComfy } from "effect-comfy/testing"
import { compareWriters, keptIn } from "../src/13-compare-prompts.ts"

const text = new TextEncoder()

/** How much was made. */
type Made = Readonly<Record<"texts" | "pictures" | "grades", number>>

const nothing: Made = { texts: 0, pictures: 0, grades: 0 }

const add = (made: Ref.Ref<Made>, what: keyof Made) => Ref.update(made, (all) => ({ ...all, [what]: all[what] + 1 }))

// Writes the request back, and more when the system message asks for the light.
const writer = (made: Ref.Ref<Made>) =>
  Model.make(
    "fake",
    "writer",
    Layer.effect(
      LanguageModel.LanguageModel,
      LanguageModel.make({
        generateText: ({ prompt }) => {
          const asked = Formatter.formatJson(prompt.content)
          const positive = String.includes(asked, "the light") ? `${asked} at dusk` : asked
          return Effect.as(add(made, "texts"), [{ type: "text" as const, text: Formatter.formatJson({ positive }) }])
        },
        streamText: () => Stream.empty
      })
    )
  )

// A ComfyUI whose pictures hold the workflow they were painted from.
const painter = (made: Ref.Ref<Made>) =>
  FakeComfy.layerClientWith({
    onPrompt: ({ promptId, workflow }) => {
      const file = { ...FakeComfy.outputImage, filename: `${promptId}.png` }
      return Effect.as(
        add(made, "pictures"),
        FakeComfy.Outcome.cases.Succeed.make({
          outputs: { "9": { images: [file] } },
          files: [{ file, bytes: text.encode(Formatter.formatJson(workflow)) }]
        })
      )
    }
  })

// Sees more of what was asked in a picture painted at dusk.
const judge = (made: Ref.Ref<Made>) =>
  Model.make(
    "fake",
    "judge",
    Layer.effect(
      DecisionModel.DecisionModel,
      DecisionModel.make({
        supportsImages: true,
        decide: ({ images }) => {
          const data = images?.[0]?.image.data
          const picture = Predicate.isString(data) ? Result.getOrElse(Base64.decodeString(data), () => "") : ""
          return Effect.as(add(made, "grades"), {
            answers: {
              adherence: { _tag: "Probability" as const, probability: String.includes(picture, "dusk") ? 0.9 : 0.4 }
            },
            usage: { inputTokens: undefined, outputTokens: undefined }
          })
        }
      })
    )
  )

layer(NodeServices.layer)("13-compare-prompts", (it) => {
  it.effect("says which writer does better, and makes nothing again the next time", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const database = `${yield* fs.makeTempDirectoryScoped()}/evals.db`
      const made = yield* Ref.make(nothing)

      // A program of its own each time: only the file outlives it.
      const run = Effect.scoped(
        Effect.gen(function* () {
          yield* Ref.set(made, nothing)
          const services = yield* Layer.build(Layer.mergeAll(writer(made), painter(made), keptIn(database)))
          return yield* Effect.provide(compareWriters(judge(made)), services)
        })
      )

      const first = yield* run
      assert.include(
        Compare.format(first.adherence),
        "The candidate scores higher.\nMean 0.400 to 0.900, a difference of +0.500"
      )
      // One text for both pictures of a case.
      assert.deepStrictEqual(yield* Ref.get(made), { texts: 16, pictures: 32, grades: 32 })

      assert.deepStrictEqual(yield* run, first)
      assert.deepStrictEqual(yield* Ref.get(made), nothing)
    })
  )
})
