/**
 * A `DecisionModel` that asks any `LanguageModel`, for those whose provider has no
 * decisions of its own: `ComfyLanguageModel`, and servers that speak OpenAI's chat API.
 *
 * It puts all questions into one message and reads the JSON that comes back, so the
 * model needs no structured output. Asked like this it does not say how sure it is: its
 * answer has the probability 1, and every other one 0. A provider with decisions, such as
 * `OpenAiDecisionModel`, tells more.
 *
 * @since 0.0.17
 */
import { Array, Effect, Formatter, Layer, Match, Option, Predicate, Record, Schema, String } from "effect"
import { AiError, type Decision, DecisionModel, LanguageModel } from "effect/ai"

type Asked = Exclude<Decision.Any, Decision.Locate>

const words = (description: Decision.Description): string =>
  Predicate.isString(description) ? description : Formatter.formatJson(description)

const choices = (criteria: Readonly<Record<string, Decision.Description | null>>): ReadonlyArray<string> =>
  Array.map(Record.toEntries(criteria), ([name, description]) =>
    description === null ? `- ${name}` : `- ${name}: ${words(description)}`
  )

/** A decision in the words that the model is asked it with, and the form of its answer. */
const question = Match.type<Asked>().pipe(
  Match.withReturnType<{ readonly lines: ReadonlyArray<string>; readonly form: string }>(),
  Match.tagsExhaustive({
    Classify: ({ criteria, instructions }) => ({
      lines: [words(instructions), "The names to choose from:", ...choices(criteria)],
      form: '"<name>"'
    }),
    Rate: ({ criteria, instructions }) => ({
      lines: [
        words(instructions),
        "The names to choose from, from lowest to highest:",
        ...choices(Record.fromEntries(Array.map(criteria, ({ description, label }) => [label, description])))
      ],
      form: '"<name>"'
    }),
    Probability: ({ criteria, instructions }) => ({
      lines: ["Is this true?", words(instructions), ...(criteria === undefined ? [] : choices(criteria))],
      form: "<true or false>"
    })
  })
)

// A small model copies the form that it sees, so it sees that of the answer and no other JSON around the questions.
const asked = (state: Schema.Json, decisions: Readonly<Record<string, Asked>>): string => {
  const questions = Array.map(Record.toEntries(decisions), ([key, decision]) => ({ key, ...question(decision) }))
  return Array.join(
    [
      Formatter.formatJson(state),
      ...Array.map(questions, ({ key, lines }) => Array.join([`Question "${key}":`, ...lines], "\n")),
      `Answer with one JSON object of this form, and nothing else:\n{${Array.join(
        Array.map(questions, ({ form, key }) => `${Formatter.formatJson(key)}: ${form}`),
        ", "
      )}}`
    ],
    "\n\n"
  )
}

const certain = (labels: ReadonlyArray<string>, label: string): Readonly<Record<string, number>> =>
  Record.fromIterableWith(labels, (each) => [each, each === label ? 1 : 0])

/** What the model said, as an answer. Nothing when it does not answer the decision. */
const answer = (decision: Asked, said: Schema.Json): Option.Option<DecisionModel.ProviderAnswer> =>
  Match.value(decision).pipe(
    Match.withReturnType<Option.Option<DecisionModel.ProviderAnswer>>(),
    Match.tagsExhaustive({
      Classify: ({ criteria }) =>
        Predicate.isString(said)
          ? Option.some({ _tag: "Classify", label: said, probabilities: certain(Record.keys(criteria), said) })
          : Option.none(),
      Rate: ({ criteria }) => {
        const labels = Array.map(criteria, ({ label }) => label)
        return Option.map(
          Array.findFirstWithIndex(labels, (label) => label === said),
          ([label, rating]) => ({ _tag: "Rate", rating, probabilities: certain(labels, label) })
        )
      },
      Probability: () =>
        Predicate.isBoolean(said) ? Option.some({ _tag: "Probability", probability: said ? 1 : 0 }) : Option.none()
    })
  )

const Said = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))

/**
 * The JSON in an answer, whatever a model wrote around it. The last counts: one that thinks
 * aloud first weighs other answers there.
 */
const read = (text: string): Effect.Effect<Readonly<Record<string, Schema.Json>>, AiError.AiError> => {
  // An answer has no object inside it.
  const objects = Array.map(Array.fromIterable(String.matchAll(text, /\{[^{}]*\}/gu)), ([found]) =>
    Schema.decodeOption(Said)(found)
  )
  return Option.match(Array.last(Array.getSomes(objects)), {
    onSome: (said) => Effect.succeed(said),
    onNone: () =>
      Effect.mapError(Schema.decodeEffect(Said)(text), (error) =>
        AiError.make({
          module: "LanguageDecisionModel",
          method: "decide",
          reason: AiError.InvalidOutputError.fromSchemaError(error)
        })
      )
  })
}

/**
 * Makes a `DecisionModel` that asks the `LanguageModel` it is given.
 *
 * The input can have pictures, if the model takes any. It cannot be asked where something
 * is in one: `Decision.locate` fails.
 *
 * **Example** (Asking a model that only writes text)
 *
 * ```ts import.meta.vitest
 * import { Effect, Schema, Stream } from "effect"
 * import { Decision, DecisionModel, LanguageModel } from "effect/ai"
 * import { LanguageDecisionModel } from "effect-comfy"
 *
 * // Stands in for a real one, such as `ComfyLanguageModel`.
 * const model = LanguageModel.make({
 *   generateText: () =>
 *     Effect.succeed([
 *       { type: "text", text: 'Sure! {"kind": "poster"}' },
 *       { type: "finish", reason: "stop", usage: { inputTokens: {}, outputTokens: {} } }
 *     ]),
 *   streamText: () => Stream.empty
 * })
 *
 * const Kind = Decision.make({
 *   input: Schema.String,
 *   decisions: {
 *     kind: Decision.classify({ instructions: "What is to be made", criteria: { photo: null, poster: null } })
 *   }
 * })
 *
 * const { answers } = await Effect.runPromise(
 *   DecisionModel.decide(Kind, { input: "HARBOR JAZZ, Oct 14, Pier Six" }).pipe(
 *     Effect.provideServiceEffect(DecisionModel.DecisionModel, LanguageDecisionModel.make),
 *     Effect.provideServiceEffect(LanguageModel.LanguageModel, model)
 *   )
 * )
 *
 * answers.kind.label // => "poster"
 * ```
 *
 * @since 0.0.17
 * @category constructors
 */
export const make: Effect.Effect<DecisionModel.DecisionModel, never, LanguageModel.LanguageModel> = Effect.gen(
  function* () {
    const model = yield* LanguageModel.LanguageModel
    return yield* DecisionModel.make({
      supportsImages: true,
      decide: Effect.fnUntraced(function* ({ decisions, images = [], state }) {
        const { content, finishReason, text, usage } = yield* model.generateText({
          prompt: [
            {
              role: "user",
              content: [
                ...Array.flatMap(images, ({ image, reference }) => [
                  { type: "text" as const, text: `Picture ${reference}:` },
                  { type: "file" as const, ...image }
                ]),
                { type: "text", text: asked(state, decisions) }
              ]
            }
          ]
        })
        const answers =
          finishReason === "content-filter"
            ? Record.map(decisions, () => ({ _tag: "Refusal" as const }))
            : Record.getSomes(
                Record.map(yield* read(text), (said, key) =>
                  Option.flatMap(Record.get(decisions, key), (decision) => answer(decision, said))
                )
              )
        const metadata = Array.findFirst(content, (part) => part.type === "response-metadata")
        return {
          answers,
          modelId: Option.isSome(metadata) ? metadata.value.modelId : undefined,
          usage: { inputTokens: usage.inputTokens.total, outputTokens: usage.outputTokens.total }
        }
      })
    })
  }
)

/**
 * A `DecisionModel` that asks the `LanguageModel` it is given.
 *
 * @since 0.0.17
 * @category layers
 */
export const layer: Layer.Layer<DecisionModel.DecisionModel, never, LanguageModel.LanguageModel> = Layer.effect(
  DecisionModel.DecisionModel,
  make
)
