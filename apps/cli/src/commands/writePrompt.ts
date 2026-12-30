/**
 * `comfy write-prompt <request> --for <skill>`: turns a plain request into a
 * prompt written for one picture model, using its Agent Skill (`effect-comfy/skills`
 * or a local `SKILL.md` file) and any OpenAI-compatible language model or a text
 * encoder running inside ComfyUI (`ComfyLanguageModel`).
 *
 * Environment variables for OpenAI-compatible services (read only when `--clip`
 * is not used):
 * - `COMFY_PROMPT_MODEL` or `OPENAI_MODEL`: fallback for `--model`.
 * - `COMFY_PROMPT_API_URL` or `OPENAI_BASE_URL`: fallback for `--api-url`
 *   (defaults to `https://api.deepseek.com` when only `DEEPSEEK_API_KEY` is
 *   set, otherwise `https://api.openai.com/v1`).
 * - `COMFY_PROMPT_API_KEY`, `OPENAI_API_KEY`, or `DEEPSEEK_API_KEY`: API key
 *   (optional, for local servers that need none).
 */
import { OpenAiClient, OpenAiLanguageModel } from "@effect/ai-openai-compat"
import {
  Array,
  Config,
  Console,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  type PlatformError,
  type Redacted,
  Schema,
  type Scope,
  Stdio,
  Stream,
  String
} from "effect"
import { type AiError, LanguageModel, Skill } from "effect/ai"
import { Argument, Command, Flag } from "effect/cli"
import type { Headers, HttpClient } from "effect/http"
import { RpcClient } from "effect/rpc"
import { ComfyClient, ComfyLanguageModel } from "effect-comfy"
import * as Skills from "effect-comfy/skills"
import { HttpUrl, HttpUrlFromString } from "../internal/config.ts"
import type { Subcommand } from "../internal/subcommand.ts"
import { about, Unusable } from "../internal/unusable.ts"

const skillNames = Array.join(
  Array.map(Skills.all, (skill) => skill.frontmatter.name),
  ", "
)

const NonEmptyEnv = Schema.Trimmed.check(Schema.isNonEmpty())
const RedactedEnv = Schema.Redacted(NonEmptyEnv)

const promptModelEnv = Config.option(Config.schema(NonEmptyEnv, "COMFY_PROMPT_MODEL"))
const openAiModelEnv = Config.option(Config.schema(NonEmptyEnv, "OPENAI_MODEL"))
const promptApiUrlEnv = Config.option(Config.schema(HttpUrl, "COMFY_PROMPT_API_URL"))
const openAiBaseUrlEnv = Config.option(Config.schema(HttpUrl, "OPENAI_BASE_URL"))
const promptApiKeyEnv = Config.option(Config.schema(RedactedEnv, "COMFY_PROMPT_API_KEY"))
const openAiApiKeyEnv = Config.option(Config.schema(RedactedEnv, "OPENAI_API_KEY"))
const deepSeekApiKeyEnv = Config.option(Config.schema(RedactedEnv, "DEEPSEEK_API_KEY"))

const loadSkill = Effect.fnUntraced(function* (
  target: string
): Effect.fn.Return<Skill.Skill, Unusable, FileSystem.FileSystem | Path.Path> {
  const bundled = Skills.byName(target)
  if (Option.isSome(bundled)) {
    return bundled.value
  }
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const info = yield* Effect.option(fs.stat(target))
  if (Option.isNone(info)) {
    return yield* new Unusable({
      given: target,
      reason: `Unknown skill (bundled: ${skillNames}) and no such SKILL.md file`
    })
  }
  const file = info.value.type === "Directory" ? path.join(target, "SKILL.md") : target
  const markdown = yield* about(file)(fs.readFileString(file))
  return yield* about(file)(Skill.fromFiles({ "SKILL.md": markdown }))
})

const readRequest = Effect.fnUntraced(function* (raw: string): Effect.fn.Return<string, Unusable, Stdio.Stdio> {
  const text = raw === "-" ? yield* about("stdin")(Stream.mkString(Stream.decodeText((yield* Stdio.Stdio).stdin))) : raw
  const trimmed = String.trim(text)
  return String.isEmpty(trimmed)
    ? yield* new Unusable({ given: raw === "-" ? "stdin" : "request", reason: "The request is empty" })
    : trimmed
})

const resolveOpenAi = Effect.fnUntraced(function* (
  modelFlag: Option.Option<string>,
  apiUrlFlag: Option.Option<URL>
): Effect.fn.Return<
  {
    readonly model: string
    readonly apiUrl: string
    readonly apiKey: Redacted.Redacted | undefined
  },
  Config.ConfigError | Unusable
> {
  const model = Option.orElse(modelFlag, () => Option.none())
  const chosenModel = Option.isSome(model) ? model : Option.orElse(yield* promptModelEnv, () => Option.none())
  const finalModel = Option.isSome(chosenModel) ? chosenModel : yield* openAiModelEnv
  if (Option.isNone(finalModel)) {
    return yield* new Unusable({
      given: "--model",
      reason:
        "Name a language model with --model (or COMFY_PROMPT_MODEL / OPENAI_MODEL), or pass --clip and --clip-type to run in ComfyUI"
    })
  }
  const promptKey = yield* promptApiKeyEnv
  const openAiKey = yield* openAiApiKeyEnv
  const deepSeekKey = yield* deepSeekApiKeyEnv
  const apiKey = Option.getOrUndefined(Option.orElse(promptKey, () => Option.orElse(openAiKey, () => deepSeekKey)))
  const promptUrl = Option.isSome(apiUrlFlag) ? apiUrlFlag : yield* promptApiUrlEnv
  const baseUrl = Option.isSome(promptUrl) ? promptUrl : yield* openAiBaseUrlEnv
  const onlyDeepSeek = Option.isNone(promptKey) && Option.isNone(openAiKey) && Option.isSome(deepSeekKey)
  const apiUrl = Option.match(baseUrl, {
    onSome: (url) => String.replace(url.href, /\/+$/u, ""),
    onNone: () => (onlyDeepSeek ? "https://api.deepseek.com" : "https://api.openai.com/v1")
  })
  return { model: finalModel.value, apiUrl, apiKey }
})

const writeWithSkill = (skill: Skill.Skill, request: string) =>
  LanguageModel.generateText({
    prompt: [
      { role: "system", content: skill.instructions },
      { role: "user", content: request }
    ]
  }).pipe(
    Effect.retry({ times: 1, while: (error) => error.isRetryable }),
    Effect.map((response) => response.text)
  )

const writeInComfy = Effect.fnUntraced(function* <E, R, EH, RH>(options: {
  readonly skill: Skill.Skill
  readonly request: string
  readonly clipFile: string
  readonly config: ComfyLanguageModel.Config
  readonly client: Effect.Effect<ComfyClient.ComfyClient["Service"], E, R>
  readonly headers: Effect.Effect<Headers.Headers, EH, RH> | undefined
}) {
  const comfyClient = yield* options.client
  const run = writeWithSkill(options.skill, options.request).pipe(
    Effect.provideServiceEffect(LanguageModel.LanguageModel, ComfyLanguageModel.make(options.clipFile, options.config)),
    Effect.provideService(ComfyClient.ComfyClient, comfyClient)
  )
  return options.headers === undefined
    ? yield* run
    : yield* Effect.provideService(run, RpcClient.CurrentHeaders, yield* options.headers)
}, Effect.scoped)

const writeInOpenAi = (
  skill: Skill.Skill,
  request: string,
  options: { readonly model: string; readonly apiUrl: string; readonly apiKey: Redacted.Redacted | undefined }
) => {
  const modelLayer = OpenAiLanguageModel.model(options.model).pipe(
    Layer.provide(OpenAiClient.layer({ apiUrl: options.apiUrl, apiKey: options.apiKey }))
  )
  return Effect.scoped(
    Effect.flatMap(Layer.build(modelLayer), (services) => Effect.provide(writeWithSkill(skill, request), services))
  )
}

/**
 * The `comfy write-prompt` subcommand. Connects to ComfyUI only when `--clip`
 * is passed.
 */
export const writePrompt = <E, R, EH = never, RH = never>(
  client: Effect.Effect<ComfyClient.ComfyClient["Service"], E, R>,
  headers?: Effect.Effect<Headers.Headers, EH, RH>
): Subcommand<
  "write-prompt",
  Unusable | Config.ConfigError | AiError.AiError | PlatformError.PlatformError | E | EH,
  FileSystem.FileSystem | Path.Path | Stdio.Stdio | HttpClient.HttpClient | Exclude<R, Scope.Scope> | RH
> =>
  Command.make(
    "write-prompt",
    {
      request: Argument.String("request").pipe(
        Argument.withDescription("What the picture should show, or - to read it from stdin")
      ),
      for: Flag.String("for").pipe(
        Flag.withDescription(`Picture model skill (${skillNames}), or the path to a SKILL.md file`)
      ),
      model: Flag.String("model").pipe(
        Flag.withSchema(NonEmptyEnv),
        Flag.withDescription("Language model name for an OpenAI-compatible API (or COMFY_PROMPT_MODEL / OPENAI_MODEL)"),
        Flag.optional
      ),
      apiUrl: Flag.String("api-url").pipe(
        Flag.withSchema(HttpUrlFromString),
        Flag.withDescription("Base URL for an OpenAI-compatible API (or COMFY_PROMPT_API_URL / OPENAI_BASE_URL)"),
        Flag.optional
      ),
      clip: Flag.String("clip").pipe(
        Flag.withSchema(NonEmptyEnv),
        Flag.withDescription("Text encoder file in ComfyUI to generate with (runs inside ComfyUI via TextGenerateV2)"),
        Flag.optional
      ),
      clipType: Flag.String("clip-type").pipe(
        Flag.withSchema(NonEmptyEnv),
        Flag.withDescription("CLIPLoader type for --clip, such as krea2, moss_image, flux3, or stable_diffusion"),
        Flag.optional
      ),
      thinking: Flag.Boolean("thinking").pipe(
        Flag.withDefault(false),
        Flag.withDescription("Enable thinking mode for ComfyUI's TextGenerateV2")
      ),
      maxLength: Flag.Int("max-length").pipe(
        Flag.withDescription("Maximum tokens for ComfyUI's TextGenerateV2"),
        Flag.optional
      ),
      seed: Flag.Int("seed").pipe(Flag.withDescription("Fixed seed for ComfyUI's TextGenerateV2"), Flag.optional),
      out: Flag.File("out").pipe(
        Flag.withDescription("Write the prompt to this file instead of printing it"),
        Flag.optional
      )
    },
    Effect.fnUntraced(function* (input) {
      const hasComfyFlag =
        Option.isSome(input.clip) ||
        Option.isSome(input.clipType) ||
        input.thinking ||
        Option.isSome(input.maxLength) ||
        Option.isSome(input.seed)
      if (hasComfyFlag && (Option.isSome(input.model) || Option.isSome(input.apiUrl))) {
        return yield* new Unusable({
          given: "--clip",
          reason: "Choose either --clip (ComfyUI) or --model / --api-url (OpenAI-compatible API), not both"
        })
      }
      if (hasComfyFlag && (Option.isNone(input.clip) || Option.isNone(input.clipType))) {
        return yield* new Unusable({
          given: Option.isNone(input.clip) ? "--clip" : "--clip-type",
          reason: "Both --clip and --clip-type are required to run a language model inside ComfyUI"
        })
      }
      const skill = yield* loadSkill(input.for)
      const request = yield* readRequest(input.request)
      let written: string
      if (Option.isSome(input.clip) && Option.isSome(input.clipType)) {
        written = yield* writeInComfy({
          skill,
          request,
          clipFile: input.clip.value,
          config: {
            type: input.clipType.value,
            ...(input.thinking ? { thinking: true } : {}),
            ...(Option.isSome(input.maxLength) ? { maxLength: input.maxLength.value } : {}),
            ...(Option.isSome(input.seed) ? { seed: input.seed.value } : {})
          },
          client,
          headers
        })
      } else {
        const openAi = yield* resolveOpenAi(input.model, input.apiUrl)
        written = yield* writeInOpenAi(skill, request, openAi)
      }
      if (Option.isNone(input.out)) {
        return yield* Console.log(written)
      }
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      yield* fs.makeDirectory(path.dirname(input.out.value), { recursive: true })
      yield* fs.writeFileString(input.out.value, `${written}\n`)
      return yield* Console.error(`wrote ${input.out.value}`)
    })
  ).pipe(Command.withDescription("Write a prompt for a picture model using its skill."))
