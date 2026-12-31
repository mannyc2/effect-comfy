/**
 * Language models that run inside ComfyUI (`CLIPLoader` + `TextGenerateV2`),
 * exposed as an Effect `LanguageModel` provider like `@effect/ai-openai`.
 *
 * Works with any text encoder ComfyUI can load and generate from (such as Krea
 * 2's Qwen3-VL 4B or MOSS-Image's Qwen3.5 9B), needs no external API key, and
 * keeps everything on the ComfyUI machine.
 *
 * @since 0.0.17
 */
import { Array, Effect, Layer, Match, Option, Predicate, Random, Record, Result, Stream } from "effect"
import { AiError, LanguageModel, Model, type Prompt, type Response, Telemetry } from "effect/ai"
import * as ComfyClient from "./ComfyClient.ts"
import * as ComfyError from "./ComfyError.ts"
import * as ComfySchema from "./ComfySchema.ts"
import type * as ApiWorkflow from "./workflow/ApiWorkflow.ts"

/**
 * Configuration for a language model loaded through ComfyUI's `CLIPLoader` and
 * `TextGenerateV2` nodes.
 *
 * @since 0.0.17
 * @category models
 */
export interface Config {
  /** What ComfyUI's `CLIPLoader` node takes this file as, such as `"krea2"`, `"moss_image"`, or `"flux3"`. */
  readonly type: string
  /** Maximum generated tokens (`TextGenerateV2.max_length`). Defaults to `4096`. */
  readonly maxLength?: number | undefined
  /** Whether to run the model in thinking mode (`TextGenerateV2.thinking`). Defaults to `false`. */
  readonly thinking?: boolean | undefined
  /** Sampling mode (`"on"` or `"off"`). Defaults to `"on"`. */
  readonly samplingMode?: "on" | "off" | undefined
  /** Sampling temperature when `samplingMode` is `"on"`. Defaults to `0.7`. */
  readonly temperature?: number | undefined
  /** Top-k sampling limit when `samplingMode` is `"on"`. Defaults to `64`. */
  readonly topK?: number | undefined
  /** Top-p sampling threshold when `samplingMode` is `"on"`. Defaults to `0.95`. */
  readonly topP?: number | undefined
  /** Min-p sampling threshold when `samplingMode` is `"on"`. Defaults to `0.05`. */
  readonly minP?: number | undefined
  /** Repetition penalty when `samplingMode` is `"on"`. Defaults to `1`. */
  readonly repetitionPenalty?: number | undefined
  /** Presence penalty when `samplingMode` is `"on"`. Defaults to `0`. */
  readonly presencePenalty?: number | undefined
  /**
   * Fixed seed for `TextGenerateV2` when `samplingMode` is `"on"`. When
   * omitted, each call draws a fresh random seed so ComfyUI does not reuse an
   * earlier answer across retries or repeated calls.
   */
  readonly seed?: number | undefined
}

const buildWorkflow = (
  file: string,
  config: Config,
  turn: { readonly system: string; readonly text: string; readonly seed: number }
): ApiWorkflow.ApiWorkflow => {
  const samplingInputs =
    config.samplingMode === "off"
      ? { sampling_mode: "off" }
      : {
          sampling_mode: "on",
          "sampling_mode.temperature": config.temperature ?? 0.7,
          "sampling_mode.top_k": config.topK ?? 64,
          "sampling_mode.top_p": config.topP ?? 0.95,
          "sampling_mode.min_p": config.minP ?? 0.05,
          "sampling_mode.repetition_penalty": config.repetitionPenalty ?? 1,
          "sampling_mode.presence_penalty": config.presencePenalty ?? 0,
          "sampling_mode.seed": turn.seed
        }
  return {
    load: { class_type: "CLIPLoader", inputs: { clip_name: file, type: config.type } },
    write: {
      class_type: "TextGenerateV2",
      inputs: {
        clip: ["load", 0],
        ...(turn.system === "" ? {} : { system_prompt: turn.system }),
        prompt: turn.text,
        max_length: config.maxLength ?? 4096,
        thinking: config.thinking ?? false,
        ...samplingInputs
      }
    },
    text: { class_type: "PreviewAny", inputs: { source: ["write", 0] } },
    thinking: { class_type: "PreviewAny", inputs: { source: ["write", 1] } }
  }
}

interface Said {
  readonly content: string | ReadonlyArray<Prompt.Part>
}

const textOf = ({ content }: Said): string =>
  Predicate.isString(content)
    ? content
    : Array.join(
        Array.flatMap(content, (part) => (part.type === "text" ? [part.text] : [])),
        "\n"
      )

const isWords = ({ content }: Said): boolean =>
  Predicate.isString(content) || Array.every(content, ({ type }) => type === "text" || type === "reasoning")

// What `TextGenerateV2` cannot honor here: silently dropping tools, schemas, or
// non-text parts would answer a different question than the caller asked.
const unsent = ({ prompt, responseFormat, toolChoice, tools }: LanguageModel.ProviderOptions): Option.Option<string> =>
  tools.length > 0 && toolChoice !== "none"
    ? Option.some("tools")
    : responseFormat.type === "json"
      ? Option.some("a schema for the answer")
      : Array.every(prompt.content, (message) => isWords(message))
        ? Option.none()
        : Option.some("pictures and tool results")

// `TextGenerateV2` takes a single prompt string per run, so multi-turn chats
// are rendered as a transcript.
const oneTurn = (messages: ReadonlyArray<Prompt.Message>): string =>
  messages.length === 1
    ? Array.join(
        Array.map(messages, (message) => textOf(message)),
        ""
      )
    : Array.join(
        Array.map(messages, (message) => `${message.role === "user" ? "User" : "You"}: ${textOf(message)}`),
        "\n\n"
      )

const shown = (outputs: ComfySchema.Outputs, node: "text" | "thinking"): string => {
  const lines = Option.getOrUndefined(Option.flatMap(Record.get(outputs, node), (entry) => Record.get(entry, "text")))
  return Array.isArray(lines)
    ? Array.join(
        Array.filter(lines, (line) => Predicate.isString(line)),
        "\n"
      )
    : ""
}

const failed = (method: "generateText" | "streamText", reason: AiError.AiErrorReason): AiError.AiError =>
  AiError.make({ module: "ComfyLanguageModel", method, reason })

type Part =
  | Response.TextPartEncoded
  | Response.ReasoningPartEncoded
  | Response.ResponseMetadataPartEncoded
  | Response.FinishPartEncoded

const toReason = Match.type<
  | ComfyError.ComfyRequestError
  | ComfyError.PromptValidationError
  | ComfyError.PromptNotFound
  | ComfyError.RunFailed
  | ComfyError.RunInterrupted
>().pipe(
  Match.tagsExhaustive({
    PromptValidationError: (error) => new AiError.InvalidRequestError({ description: error.message }),
    ComfyRequestError: (error) =>
      ComfyError.isTransient(error)
        ? new AiError.InternalProviderError({ description: error.message })
        : new AiError.InvalidRequestError({ description: error.message }),
    PromptNotFound: (error) => new AiError.InternalProviderError({ description: error.message }),
    RunFailed: (error) => new AiError.InternalProviderError({ description: error.message }),
    RunInterrupted: (error) => new AiError.InternalProviderError({ description: error.message })
  })
)

/**
 * Constructs an Effect `LanguageModel` service backed by ComfyUI's
 * `TextGenerateV2` node.
 *
 * @since 0.0.17
 * @category constructors
 */
export const make = Effect.fnUntraced(function* (
  file: string,
  config: Config
): Effect.fn.Return<LanguageModel.LanguageModel, never, ComfyClient.ComfyClient> {
  const comfy = yield* ComfyClient.ComfyClient

  const runPrompt = Effect.fnUntraced(function* (
    method: "generateText" | "streamText",
    options: LanguageModel.ProviderOptions
  ): Effect.fn.Return<Array<Part>, AiError.AiError> {
    Telemetry.addGenAIAnnotations(options.span, {
      provider: { name: "comfyui" },
      operation: { name: "chat" },
      request: { model: file }
    })
    const missing = unsent(options)
    if (Option.isSome(missing)) {
      return yield* failed(
        method,
        new AiError.InvalidUserInputError({
          description: `ComfyLanguageModel doesn't send ${missing.value} to ComfyUI.`
        })
      )
    }
    const [said, system] = Array.partition(options.prompt.content, (message) =>
      message.role === "system" ? Result.fail(message) : Result.succeed(message)
    )
    const seed = config.seed ?? (yield* Random.nextIntBetween(0, Number.MAX_SAFE_INTEGER))
    const workflow = buildWorkflow(file, config, {
      system: Array.join(
        Array.map(system, (message) => message.content),
        "\n\n"
      ),
      text: oneTurn(said),
      seed
    })
    const outputs = yield* ComfySchema.outputsOf(comfy("Run", { workflow })).pipe(
      Effect.mapError((error) => failed(method, toReason(error)))
    )
    const thinking = shown(outputs, "thinking")
    return [
      ...(thinking === "" ? [] : [{ type: "reasoning" as const, text: thinking }]),
      { type: "text" as const, text: shown(outputs, "text") },
      { type: "response-metadata" as const, modelId: file },
      // `TextGenerateV2` does not report token counts or whether `max_length` truncated the answer.
      { type: "finish" as const, reason: "stop" as const, usage: { inputTokens: {}, outputTokens: {} } }
    ]
  })

  return yield* LanguageModel.make({
    generateText: (options) => runPrompt("generateText", options),
    // ComfyUI emits the generated string once the node completes.
    streamText: (options) =>
      Stream.fromIterableEffect(
        Effect.map(runPrompt("streamText", options), (parts) =>
          Array.flatMap(parts, (part): ReadonlyArray<Response.StreamPartEncoded> => {
            switch (part.type) {
              case "text":
                return [
                  { type: "text-start", id: "text" },
                  { type: "text-delta", id: "text", delta: part.text },
                  { type: "text-end", id: "text" }
                ]
              case "reasoning":
                return [
                  { type: "reasoning-start", id: "thinking" },
                  { type: "reasoning-delta", id: "thinking", delta: part.text },
                  { type: "reasoning-end", id: "thinking" }
                ]
              default:
                return [part]
            }
          })
        )
      )
  })
})

/**
 * Provides `LanguageModel.LanguageModel` backed by ComfyUI's `TextGenerateV2`.
 *
 * @since 0.0.17
 * @category layers
 */
export const layer = (
  file: string,
  config: Config
): Layer.Layer<LanguageModel.LanguageModel, never, ComfyClient.ComfyClient> =>
  Layer.effect(LanguageModel.LanguageModel, make(file, config))

/**
 * An Effect `Model` for a ComfyUI text encoder that can generate text, such as
 * `qwen3vl_4b_fp8_scaled.safetensors` with `{ type: "krea2" }`.
 *
 * **Example** (Generating a prompt inside ComfyUI)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { LanguageModel } from "effect/ai"
 * import { ComfyLanguageModel } from "effect-comfy"
 * import { FakeComfy } from "effect-comfy/testing"
 *
 * const Comfy = FakeComfy.layerClientWith({
 *   onPrompt: ({ workflow }) =>
 *     Effect.succeed(
 *       FakeComfy.Outcome.cases.Succeed.make({
 *         outputs: { text: { text: [`Expanded: ${String(workflow["write"]?.inputs["prompt"])}`] } }
 *       })
 *     )
 * })
 *
 * const { text } = await Effect.runPromise(
 *   LanguageModel.generateText({ prompt: "a red barn at dusk" }).pipe(
 *     Effect.provide(ComfyLanguageModel.model("qwen3vl_4b_fp8_scaled.safetensors", { type: "krea2" })),
 *     Effect.provide(Comfy)
 *   )
 * )
 *
 * text // => "Expanded: a red barn at dusk"
 * ```
 *
 * @since 0.0.17
 * @category models
 */
export const model = (
  file: string,
  config: Config
): Model.Model<"comfyui", LanguageModel.LanguageModel, ComfyClient.ComfyClient> =>
  Model.make("comfyui", file, layer(file, config))
