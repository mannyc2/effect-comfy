import { assert, describe, it } from "@effect/vitest"
import { Effect, Formatter, Predicate, Result, Schema, Stream } from "effect"
import { Decision, DecisionModel, LanguageModel, type Prompt } from "effect/ai"
import * as LanguageDecisionModel from "../src/LanguageDecisionModel.ts"

/** Asks a language model that answers with this text, and gives what it was asked too. */
const asking = (answer: string, reason: "stop" | "content-filter" = "stop") => {
  const asked: Array<Prompt.Prompt> = []
  const model = LanguageModel.make({
    generateText: ({ prompt }) => {
      asked.push(prompt)
      return Effect.succeed([
        { type: "text", text: answer },
        { type: "finish", reason, usage: { inputTokens: { total: 40 }, outputTokens: { total: 5 } } }
      ])
    },
    streamText: () => Stream.empty
  })
  return {
    asked,
    on: <A, E>(program: Effect.Effect<A, E, DecisionModel.DecisionModel>) =>
      program.pipe(
        Effect.provideServiceEffect(DecisionModel.DecisionModel, LanguageDecisionModel.make),
        Effect.provideServiceEffect(LanguageModel.LanguageModel, model)
      )
  }
}

const Look = Decision.make({
  input: Schema.Struct({ request: Schema.String }),
  decisions: {
    kind: Decision.classify({ instructions: "What is it", criteria: { photo: "from a camera", poster: null } }),
    detail: Decision.rate({
      instructions: "How much is in it",
      criteria: [
        { label: "little", description: "one thing" },
        { label: "much", description: "many things" }
      ]
    }),
    text: Decision.probability({ instructions: "It has words to read" })
  }
})
const look = DecisionModel.decide(Look, { input: { request: "a poster" } })

describe("a language model that decides", () => {
  it.effect("is asked all in one message, and is certain of what it says", () =>
    Effect.gen(function* () {
      const { asked, on } = asking('Here:\n```json\n{"kind": "poster", "detail": "much", "text": true}\n```')
      const { answers } = yield* on(look)
      assert.deepStrictEqual(
        [answers.kind.label, answers.detail.label, answers.text.probability],
        ["poster", "much", 1]
      )
      assert.deepStrictEqual({ ...answers.kind.probabilities }, { photo: 0, poster: 1 })
      assert.strictEqual(asked.length, 1)
      for (const part of ["a poster", "What is it", "from a camera", "many things", "It has words to read"]) {
        assert.include(Formatter.formatJson(asked), part)
      }
    })
  )

  it.effect("answers with its last word, whatever it thought before and says after", () =>
    Effect.gen(function* () {
      const thinks = '<think>{"kind": "photo", "detail": "little", "text": false}? The form is {name}.</think>'
      const { answers } = yield* asking(
        `${thinks}\n{"kind": "poster", "detail": "much", "text": true}\n(as {asked})`
      ).on(look)
      assert.deepStrictEqual([answers.kind.label, answers.text.probability], ["poster", 1])
    })
  )

  it.effect.each<readonly [what: string, answer: string]>([
    ["no JSON", "I would make a poster."],
    ["a name that is none of them", '{"kind": "toString", "detail": "much", "text": true}'],
    ["a step that is none of them", '{"kind": "photo", "detail": "some", "text": true}'],
    ["a word in place of true or false", '{"kind": "photo", "detail": "much", "text": "yes"}'],
    ["one answer too few", '{"kind": "photo", "text": true}']
  ])("fails for %s", ([, answer]) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(asking(answer).on(look))
      assert.isTrue(Predicate.isTagged(error, "AiError"))
    })
  )

  it.effect("says that a model refused when it did", () =>
    Effect.gen(function* () {
      const { outcomes } = yield* asking("", "content-filter").on(
        DecisionModel.decideSettled(Look, { input: { request: "a poster" } })
      )
      assert.strictEqual(Result.isFailure(outcomes.kind) ? outcomes.kind.failure.reason : "answered", "Refused")
    })
  )
})
