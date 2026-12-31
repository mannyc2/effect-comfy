/**
 * DeepSeek V4.1 Flash (`deepseek-flash`) through its OpenAI-compatible API.
 */
import { OpenAiClient, OpenAiLanguageModel } from "@effect/ai-openai-compat"
import { Config, Layer } from "effect"
import { Model } from "effect/ai"
import { FetchHttpClient } from "effect/http"
import { LanguageDecisionModel } from "effect-comfy"

/** DeepSeek V4.1 Flash for writing prompts. */
export const writer = OpenAiLanguageModel.model("deepseek-flash")

/** DeepSeek V4.1 Flash with thinking disabled (required when demanding a tool call, such as boxes). */
export const withoutThinking = OpenAiLanguageModel.model("deepseek-flash", { thinking: { type: "disabled" } })

const inJson = OpenAiLanguageModel.model("deepseek-flash", { response_format: { type: "json_object" } })

/** DeepSeek V4.1 Flash as a vision + text `DecisionModel`. */
export const judge = Model.make("openai", "deepseek-flash", LanguageDecisionModel.layer.pipe(Layer.provide(inJson)))

/** Live HTTP client for DeepSeek, reading `DEEPSEEK_API_KEY`. */
export const client = OpenAiClient.layerConfig({
  apiKey: Config.Redacted("DEEPSEEK_API_KEY"),
  apiUrl: Config.succeed("https://api.deepseek.com")
}).pipe(Layer.provide(FetchHttpClient.layer))
