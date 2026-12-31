/** The guide `write-a-prompt` shows what the fake ComfyUI writes, which goes by words of the library's own texts. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, Predicate, Stream, String } from "effect"
import { DecisionModel, LanguageModel } from "effect/ai"
import { LanguageDecisionModel } from "effect-comfy"
import * as Skills from "effect-comfy/skills"
import { writes } from "../../src/program/writer.ts"

const writer = LanguageModel.make({
  generateText: ({ prompt }) =>
    Effect.succeed([
      {
        type: "text",
        text: writes(
          "",
          Array.join(
            Array.flatMap(prompt.content, ({ content }) =>
              Predicate.isString(content)
                ? [content]
                : Array.getSomes(
                    Array.map(content, (part) => ("text" in part ? Option.some(part.text) : Option.none<string>()))
                  )
            ),
            "\n"
          )
        )
      },
      { type: "finish", reason: "stop", usage: { inputTokens: {}, outputTokens: {} } }
    ]),
  streamText: () => Stream.empty
})

describe("the fake's language model", () => {
  it.effect("chooses the model for lettering when a request speaks of it", () =>
    Effect.gen(function* () {
      const chosen = yield* Skills.choose("a wooden sign with the lettering SET SAIL", [
        Skills.flux3Klein,
        Skills.ideogram4,
        Skills.krea2
      ])
      assert.deepStrictEqual(chosen, Option.some(Skills.ideogram4))
    }).pipe(
      Effect.provideServiceEffect(DecisionModel.DecisionModel, LanguageDecisionModel.make),
      Effect.provideServiceEffect(LanguageModel.LanguageModel, writer)
    )
  )

  it("writes JSON with a skill that asks for it, and prose with the others", () => {
    assert.isTrue(String.startsWith(writes(Skills.ideogram4.instructions, "a sign"), "{"))
    for (const skill of [Skills.krea2, Skills.flux3Klein]) {
      assert.isTrue(String.startsWith(writes(skill.instructions, "a boat"), "A small wooden sailboat"))
    }
  })
})
