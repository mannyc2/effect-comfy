/**
 * `comfy write-prompt <request> --for <workflow>`: turns a plain request into a
 * prompt written the way the workflow's model reads one, by that model's Agent
 * Skill (`effect-comfy/skills`, or a folder of your own with `--skills`). It is
 * written by any OpenAI-compatible language model, or by a text encoder inside
 * ComfyUI (`ComfyLanguageModel`).
 *
 * `--for` also takes the name of a model or of a skill, and the folder of a skill, such as
 * the one that a model's maker publishes. The files that its SKILL.md names go with it.
 * Without `--for`, the language model first chooses among the models that ComfyUI has.
 *
 * Environment variables for OpenAI-compatible services (read only when `--clip`
 * is not used):
 * - `COMFY_PROMPT_MODEL` or `OPENAI_MODEL`: fallback for `--model`.
 * - `COMFY_PROMPT_API_URL` or `OPENAI_BASE_URL`: fallback for `--api-url`
 *   (defaults to `https://api.deepseek.com` when only `DEEPSEEK_API_KEY` is
 *   set, otherwise `https://api.openai.com/v1`).
 * - `COMFY_PROMPT_API_KEY`: the API key, for whatever URL that is.
 * - `OPENAI_API_KEY` and `DEEPSEEK_API_KEY`: used when that is not set, and sent only to
 *   whom they are for: OpenAI or `OPENAI_BASE_URL`, and DeepSeek.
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
  Record,
  type Redacted,
  Result,
  Schema,
  type Scope,
  Stdio,
  Stream,
  String
} from "effect"
import { type AiError, DecisionModel, LanguageModel, Skill } from "effect/ai"
import { Argument, Command, Flag } from "effect/cli"
import type { Headers, HttpClient } from "effect/http"
import { RpcClient } from "effect/rpc"
import { ComfyClient, ComfyLanguageModel, LanguageDecisionModel } from "effect-comfy"
import type { RpcCli } from "effect-comfy/cli"
import * as Skills from "effect-comfy/skills"
import { EditorWorkflow, NodeSpec, Recipe, Workflow } from "effect-comfy/workflow"
import { HttpUrl, HttpUrlFromString } from "../internal/config.ts"
import { nodeClasses } from "../internal/nodeClasses.ts"
import { objectInfoFlag } from "../internal/objectInfo.ts"
import { isDeclared, printDeclared } from "../internal/printError.ts"
import type { Subcommand } from "../internal/subcommand.ts"
import { about, safe, Unusable } from "../internal/unusable.ts"
import { readWorkflowFile } from "../internal/workflows.ts"

const listed = (names: ReadonlyArray<string>): string => Array.join(names, ", ")

const NonEmptyEnv = Schema.Trimmed.check(Schema.isNonEmpty())
const RedactedEnv = Schema.Redacted(NonEmptyEnv)

const promptModelEnv = Config.option(Config.schema(NonEmptyEnv, "COMFY_PROMPT_MODEL"))
const openAiModelEnv = Config.option(Config.schema(NonEmptyEnv, "OPENAI_MODEL"))
const promptApiUrlEnv = Config.option(Config.schema(HttpUrl, "COMFY_PROMPT_API_URL"))
const openAiBaseUrlEnv = Config.option(Config.schema(HttpUrl, "OPENAI_BASE_URL"))
const promptApiKeyEnv = Config.option(Config.schema(RedactedEnv, "COMFY_PROMPT_API_KEY"))
const openAiApiKeyEnv = Config.option(Config.schema(RedactedEnv, "OPENAI_API_KEY"))
const deepSeekApiKeyEnv = Config.option(Config.schema(RedactedEnv, "DEEPSEEK_API_KEY"))

// How a skill names one of its files, as in `references/guide.txt`. Its scripts are for an agent to run.
const namesOfFiles = /[^\s"'`()[\]<>|\\]+\.(?:md|txt|json|ya?ml|csv)\b/gu

const filesNamedIn = (instructions: string): ReadonlyArray<string> =>
  Array.dedupe(
    Array.filter(
      Array.map(Array.fromIterable(String.matchAll(instructions, namesOfFiles)), ([name]) =>
        String.replace(name, /^(?:\.\/)+/u, "")
      ),
      (name) => !String.includes(name, "://")
    )
  )

/**
 * The skill in a `SKILL.md`, or in the folder that holds one, with the files of the
 * folder that it names. What it names elsewhere, by `..` or a link, is not read: the
 * language model would be sent a file that is not the skill's.
 */
const readSkill = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const markdown = String.toLowerCase(path.extname(file)) === ".md" ? file : path.join(file, "SKILL.md")
  return yield* about(markdown)(
    Effect.gen(function* () {
      const text = yield* fs.readFileString(markdown)
      const { instructions } = yield* Skill.fromFiles({ "SKILL.md": text })
      const itself = yield* fs.realPath(markdown)
      const folder = `${yield* fs.realPath(path.dirname(markdown))}${path.sep}`
      const named = yield* Effect.forEach(filesNamedIn(instructions), (name) =>
        Effect.map(Effect.option(fs.realPath(path.join(folder, name))), (real) => ({
          name,
          real: Option.filter(real, (place) => String.startsWith(place, folder))
        }))
      )
      const missing = Array.filter(named, ({ real }) => Option.isNone(real))
      if (missing.length > 0) {
        const names = listed(Array.map(missing, ({ name }) => name))
        yield* Console.error(`${safe(markdown)} names ${safe(names)}, which its folder does not have`)
      }
      const files = yield* Effect.forEach(
        Array.filterMap(named, ({ name, real }) =>
          Option.match(real, {
            onNone: () => Result.failVoid,
            onSome: (place) => (place === itself ? Result.failVoid : Result.succeed([name, place] as const))
          })
        ),
        ([name, place]) => Effect.map(fs.readFileString(place), (inside) => [name, inside] as const)
      )
      return yield* Skill.fromFiles({ ...Record.fromEntries(files), "SKILL.md": text })
    })
  )
})

/** The skills of a folder that has one in each of its folders, as `skills/` of this repository has. */
const readSkills = Effect.fnUntraced(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const inside = yield* about(folder)(fs.readDirectory(folder))
  const withSkill = yield* Effect.filter(inside, (name) =>
    Effect.orElseSucceed(fs.exists(path.join(folder, name, "SKILL.md")), () => false)
  )
  return withSkill.length === 0
    ? yield* new Unusable({ given: folder, reason: "None of its folders has a SKILL.md" })
    : yield* Effect.forEach(withSkill, (name) => readSkill(path.join(folder, name)))
})

/** Why no skill is for a workflow, when it tells which models make its picture. */
const withoutSkill = (models: ReadonlyArray<string>, skills: ReadonlyArray<Skill.Skill>): string => {
  const [model, ...others] = models
  if (model === undefined) {
    return "It does not tell which model it draws with"
  }
  return others.length === 0 && Option.isSome(Skills.forModel(model, skills))
    ? `The skill for ${model} is not for what this workflow makes: it may be for whole pictures and not for changes to one, or for videos`
    : `No skill is for what it makes with ${listed(models)}`
}

/** A workflow and the skill for its model. ComfyUI is asked for node classes only when the file alone does not tell. */
const readWithSkill = Effect.fnUntraced(function* <E, R, EH, RH>(
  file: string,
  skills: ReadonlyArray<Skill.Skill>,
  saved: Option.Option<NodeSpec.ObjectInfo>,
  client: Effect.Effect<ComfyClient.ComfyClient["Service"], E, R>,
  headers: Effect.Effect<Headers.Headers, EH, RH> | undefined
) {
  const workflow = yield* readWorkflowFile(file)
  const known = Workflow.isEditor(workflow) ? Option.none() : Skills.forWorkflow(workflow, { skills })
  if (Option.isSome(known)) {
    return { workflow, skill: known.value }
  }
  const specs = NodeSpec.fromObjectInfo(yield* nodeClasses(Workflow.classTypes(workflow), saved, client, headers))
  const api = Workflow.isEditor(workflow) ? yield* EditorWorkflow.toApi(workflow, specs) : workflow
  return yield* Option.match(Skills.forWorkflow(api, { skills, specs }), {
    onSome: (skill) => Effect.succeed({ workflow, skill }),
    onNone: () =>
      new Unusable({
        given: file,
        reason: `${withoutSkill(Recipe.make(api, specs).models, skills)}. Name one with --for: ${listed(
          Array.map(skills, (skill) => skill.frontmatter.name)
        )}`
      })
  })
})

/** What `--for` names: a skill, a file that is one, a workflow, or a model. */
const findSkill = Effect.fnUntraced(function* <E, R, EH, RH>(
  target: string,
  skills: ReadonlyArray<Skill.Skill>,
  saved: Option.Option<NodeSpec.ObjectInfo>,
  client: Effect.Effect<ComfyClient.ComfyClient["Service"], E, R>,
  headers: Effect.Effect<Headers.Headers, EH, RH> | undefined
) {
  const named = Skills.byName(target, skills)
  if (Option.isSome(named)) {
    return named.value
  }
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const extension = String.toLowerCase(path.extname(target))
  if (extension === ".json" || extension === ".png") {
    const { skill, workflow } = yield* readWithSkill(target, skills, saved, client, headers)
    yield* Console.error(`writing for ${skill.frontmatter.name}, the model of ${safe(target)}`)
    const makesVideo = Option.exists(Record.get(skill.frontmatter.metadata ?? {}, "makes"), (makes) =>
      String.includes(makes, "video")
    )
    if (makesVideo && Array.some(Workflow.classTypes(workflow), (type) => String.startsWith(type, "LoadImage"))) {
      yield* Console.error(
        "The workflow loads a picture, which the language model does not see. Say in the request what it is for, such as: the video starts on this picture"
      )
    }
    return skill
  }
  if (extension === ".md" || (yield* Effect.orElseSucceed(fs.exists(path.join(target, "SKILL.md")), () => false))) {
    const skill = yield* readSkill(target)
    const files = Record.keys(skill.files)
    if (files.length > 0) {
      yield* Console.error(`writing with ${skill.frontmatter.name} and its ${safe(listed(files))}`)
    }
    return skill
  }
  return yield* Option.match(Skills.forModel(target, skills), {
    onSome: (skill) => Effect.succeed(skill),
    onNone: () =>
      new Unusable({
        given: target,
        reason: `This is no workflow, model or skill that is known. The skills are ${listed(
          Array.map(skills, (skill) => skill.frontmatter.name)
        )}`
      })
  })
})

// The rest of a description is for whoever looks for the skill.
const reasonFor = ({ frontmatter: { description } }: Skill.Skill): string =>
  Option.getOrElse(
    Option.flatMap(String.match(description, /(?<=\. )Good [^.]*\./u), (found) => Array.head(found)),
    () => description
  )

/** The skill that suits a request best, of the models that ComfyUI has. */
const chooseSkill = Effect.fnUntraced(function* <E, R, EH, RH>(
  request: string,
  skills: ReadonlyArray<Skill.Skill>,
  client: Effect.Effect<ComfyClient.ComfyClient["Service"], E, R>,
  headers: Effect.Effect<Headers.Headers, EH, RH> | undefined
) {
  const listing = Effect.scoped(
    Effect.flatMap(client, (comfy) =>
      Effect.forEach(["diffusion_models", "checkpoints"], (folder) => comfy("ListModels", { folder }), {
        concurrency: 2
      })
    )
  )
  const files = yield* headers === undefined
    ? listing
    : Effect.provideServiceEffect(listing, RpcClient.CurrentHeaders, headers)
  const found = Skills.forModels(Array.flatten(files), skills)
  const names = listed(Array.map(found, ({ frontmatter }) => frontmatter.name))
  const chosen = yield* Skills.choose(request, found).pipe(
    Effect.retry({ times: 1, while: (error) => error.isRetryable }),
    Effect.mapError((error) => unanswered(error)),
    Effect.provideServiceEffect(DecisionModel.DecisionModel, LanguageDecisionModel.make)
  )
  return yield* Option.match(chosen, {
    onNone: () =>
      new Unusable({
        given: "ComfyUI",
        reason: `No skill is for a model that it has. Name one with --for: ${listed(
          Array.map(skills, ({ frontmatter }) => frontmatter.name)
        )}`
      }),
    onSome: (skill) =>
      Effect.as(
        Console.error(
          found.length === 1
            ? `writing for ${names}, the only model of this ComfyUI with a skill`
            : `writing for ${skill.frontmatter.name}, since its skill says: ${safe(reasonFor(skill))}\nchosen from ${names}. Name another with --for`
        ),
        skill
      )
  })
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
  const promptUrl = Option.isSome(apiUrlFlag) ? apiUrlFlag : yield* promptApiUrlEnv
  const openAiUrl = yield* openAiBaseUrlEnv
  const onlyDeepSeek = Option.isNone(promptKey) && Option.isNone(openAiKey) && Option.isSome(deepSeekKey)
  const url = Option.getOrElse(
    Option.orElse(promptUrl, () => openAiUrl),
    () => new URL(onlyDeepSeek ? "https://api.deepseek.com" : "https://api.openai.com/v1")
  )
  const isOpenAi = url.host === "api.openai.com" || Option.exists(openAiUrl, ({ href }) => href === url.href)
  const apiKey = Option.firstSomeOf([
    promptKey,
    url.host === "api.deepseek.com" ? deepSeekKey : Option.none(),
    isOpenAi ? openAiKey : Option.none()
  ])
  return {
    model: finalModel.value,
    apiUrl: String.replace(url.href, /\/+$/u, ""),
    apiKey: Option.getOrUndefined(apiKey)
  }
})

const unanswered = ({ reason }: AiError.AiError) =>
  new Unusable({ given: "the language model", reason: reason.message })

const writeWithSkill = (skill: Skill.Skill, request: string) =>
  LanguageModel.generateText({
    prompt: [
      { role: "system", content: Skills.systemMessage(skill) },
      { role: "user", content: request }
    ]
  }).pipe(
    Effect.retry({ times: 1, while: (error) => error.isRetryable }),
    Effect.mapBoth({
      onFailure: (error) => unanswered(error),
      onSuccess: ({ text }) => String.trim(text)
    }),
    Effect.filterOrFail(
      (text) => String.isNonEmpty(text),
      () =>
        new Unusable({
          given: "the language model",
          reason: "It answered without a prompt. One that thinks first may need more room: see --max-length"
        })
    )
  )

/** Runs `writing` with a language model inside ComfyUI. */
const inComfy = Effect.fnUntraced(function* <A, EW, RW, E, R, EH, RH>(
  writing: Effect.Effect<A, EW, RW>,
  options: {
    readonly clipFile: string
    readonly config: ComfyLanguageModel.Config
    readonly client: Effect.Effect<ComfyClient.ComfyClient["Service"], E, R>
    readonly headers: Effect.Effect<Headers.Headers, EH, RH> | undefined
  }
) {
  const comfyClient = yield* options.client
  const run = writing.pipe(
    Effect.provideServiceEffect(LanguageModel.LanguageModel, ComfyLanguageModel.make(options.clipFile, options.config)),
    Effect.provideService(ComfyClient.ComfyClient, comfyClient)
  )
  return options.headers === undefined
    ? yield* run
    : yield* Effect.provideService(run, RpcClient.CurrentHeaders, yield* options.headers)
}, Effect.scoped)

/** Runs `writing` with a language model behind an OpenAI-compatible API. */
const inOpenAi = <A, E, R>(
  writing: Effect.Effect<A, E, R>,
  options: { readonly model: string; readonly apiUrl: string; readonly apiKey: Redacted.Redacted | undefined }
) => {
  const modelLayer = OpenAiLanguageModel.model(options.model).pipe(
    Layer.provide(OpenAiClient.layer({ apiUrl: options.apiUrl, apiKey: options.apiKey }))
  )
  return Effect.scoped(Effect.flatMap(Layer.build(modelLayer), (services) => Effect.provide(writing, services)))
}

/**
 * The `comfy write-prompt` subcommand. Connects to ComfyUI only for `--clip`, to see
 * its models when `--for` is not given, and for a workflow in the editor's format or
 * with partner nodes when `--object-info` is not given.
 */
export const writePrompt = <E, R, EH = never, RH = never>(
  client: Effect.Effect<ComfyClient.ComfyClient["Service"], E, R>,
  headers?: Effect.Effect<Headers.Headers, EH, RH>
): Subcommand<
  "write-prompt",
  Unusable | Config.ConfigError | PlatformError.PlatformError | Schema.SchemaError | RpcCli.ProcedureFailed | E | EH,
  FileSystem.FileSystem | Path.Path | Stdio.Stdio | HttpClient.HttpClient | Exclude<R, Scope.Scope> | RH
> =>
  Command.make(
    "write-prompt",
    {
      request: Argument.String("request").pipe(
        Argument.withDescription("What the picture or video should show, or - to read it from stdin")
      ),
      for: Flag.String("for").pipe(
        Flag.withDescription(
          `What the prompt is for. Without it, the language model chooses among the models that ComfyUI has. A workflow file, a PNG that ComfyUI saved, a model's name, or a skill (${listed(
            Array.map(Skills.all, (skill) => skill.frontmatter.name)
          )}, or the folder of any other)`
        ),
        Flag.optional
      ),
      skills: Flag.Directory("skills", { mustExist: true }).pipe(
        Flag.withDescription(
          "A folder of your own skills, each in a folder with a SKILL.md. One with the name of a bundled skill replaces it"
        ),
        Flag.optional
      ),
      objectInfo: objectInfoFlag,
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
    Effect.fnUntraced(
      function* (input) {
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
        const writer =
          Option.isSome(input.clip) && Option.isSome(input.clipType)
            ? {
                clipFile: input.clip.value,
                config: {
                  type: input.clipType.value,
                  ...(input.thinking ? { thinking: true } : {}),
                  ...(Option.isSome(input.maxLength) ? { maxLength: input.maxLength.value } : {}),
                  ...(Option.isSome(input.seed) ? { seed: input.seed.value } : {})
                }
              }
            : yield* resolveOpenAi(input.model, input.apiUrl)
        const own = Option.isSome(input.skills) ? yield* readSkills(input.skills.value) : []
        const skills = [...Skills.all, ...own]
        const named = Option.isSome(input.for)
          ? Option.some(yield* findSkill(input.for.value, skills, input.objectInfo, client, headers))
          : Option.none()
        const request = yield* readRequest(input.request)
        const writing = Effect.flatMap(
          Option.match(named, {
            onNone: () => chooseSkill(request, skills, client, headers),
            onSome: (skill) => Effect.succeed(skill)
          }),
          (skill) => writeWithSkill(skill, request)
        )
        const written =
          "clipFile" in writer
            ? yield* inComfy(writing, { ...writer, client, headers })
            : yield* inOpenAi(writing, writer)
        if (Option.isNone(input.out)) {
          return yield* Console.log(written)
        }
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* Effect.andThen(
          fs.makeDirectory(path.dirname(input.out.value), { recursive: true }),
          fs.writeFileString(input.out.value, `${written}\n`)
        ).pipe(
          // It took a language model to write, so it is not lost with the file.
          Effect.tapError(() => Console.log(written)),
          about(input.out.value)
        )
        return yield* Console.error(`wrote ${input.out.value}`)
      },
      Effect.catchIf(
        (error) => isDeclared(error),
        (error) => printDeclared(error, "write-prompt")
      )
    )
  ).pipe(Command.withDescription("Write a prompt in the form that a picture or video model reads."))
