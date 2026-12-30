/**
 * A `DecisionModel` backed by any `LanguageModel` (such as DeepSeek V4.1 Flash,
 * which sees pictures and speaks JSON mode but has no dedicated Decisions API).
 *
 * Because all benchmark checks go through Effect's `Decision` API, swapping
 * this layer for `OpenAiDecisionModel.model("gpt-6-luna")` takes one line.
 */
import { Array, Effect, Formatter, Layer, Option, Predicate, Record, Schema } from "effect"
import { AiError, DecisionModel, LanguageModel } from "effect/ai"

const Answers = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Boolean))

/**
 * Turns a `LanguageModel` into a `DecisionModel` for yes/no (`Probability`)
 * decisions: each `true` maps to probability `1` and `false` to `0`.
 */
export const layer: Layer.Layer<DecisionModel.DecisionModel, never, LanguageModel.LanguageModel> = Layer.effect(
  DecisionModel.DecisionModel,
  Effect.gen(function* () {
    const model = yield* LanguageModel.LanguageModel
    return yield* DecisionModel.make({
      supportsImages: true,
      decide: Effect.fnUntraced(function* ({ decisions, images = [], state }) {
        const statements = Record.map(
          Record.filter(decisions, (decision) => Predicate.isTagged(decision, "Probability")),
          ({ criteria, instructions }) => ({ statement: instructions, ...criteria })
        )
        const { content, finishReason, text, usage } = yield* model.generateText({
          prompt: [
            {
              role: "user",
              content: [
                ...Array.flatMap(images, ({ image, reference }) => [
                  { type: "text" as const, text: `Picture ${reference}:` },
                  { type: "file" as const, ...image }
                ]),
                {
                  type: "text",
                  text:
                    `${Formatter.formatJson(state)}\n` +
                    "Is each statement true? Answer with a JSON object that gives true or false " +
                    `for each key: ${Formatter.formatJson(statements)}`
                }
              ]
            }
          ]
        })
        const answers =
          finishReason === "content-filter"
            ? Record.map(statements, () => ({ _tag: "Refusal" as const }))
            : Record.map(
                yield* Effect.mapError(Schema.decodeEffect(Answers)(text), (error) =>
                  AiError.make({
                    module: "Judge",
                    method: "decide",
                    reason: AiError.InvalidOutputError.fromSchemaError(error)
                  })
                ),
                (yes) => ({ _tag: "Probability" as const, probability: yes ? 1 : 0 })
              )
        const metadata = Array.findFirst(content, (part) => part.type === "response-metadata")
        return {
          answers,
          modelId: Option.isSome(metadata) ? metadata.value.modelId : undefined,
          usage: { inputTokens: usage.inputTokens.total, outputTokens: usage.outputTokens.total }
        }
      })
    })
  })
)
