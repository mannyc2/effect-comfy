/**
 * Which skill writes the prompts for a model: found by the name of the model's file,
 * or from a workflow. No language model is asked and nothing is guessed, so a model
 * without a skill, or with two that fit it as well, gives none. Only `choose`, for a
 * request that names no model, asks one.
 *
 * What a skill is for stands in its header, under `metadata`:
 *
 * - `model-files`: how the names of the model's files begin, such as `krea 2`. Several
 *   are separated by commas. A number that a name goes on with is another version, so
 *   `my model` is not for `my_model_2`, and `my model 2` is. How a GGUF file is packed,
 *   such as `Q4_K_M`, reads `gguf`. The skill's own name counts too, when it is all of the
 *   model's name.
 * - `clip-type`: the `type` that ComfyUI's `CLIPLoader` has for the model, when no other
 *   model has the same.
 * - `makes`: `image`, `video`, or `edit` for a change to a picture that the model is given.
 *   Several are separated by commas.
 *
 * Every function takes the skills to choose from, so a list with your own is all it
 * takes to add one: `[...Skills.all, mine]`. Of two skills with one name the later
 * counts, so your own `krea-2` takes the place of the one that is here.
 *
 * @since 0.0.17
 */
import { Array, Effect, Option, Predicate, Record, Schema, String } from "effect"
import { type AiError, Decision, DecisionModel, type Skill } from "effect/ai"
import { modelName } from "../internal/modelFiles.ts"
import * as ApiWorkflow from "../workflow/ApiWorkflow.ts"
import type * as NodeSpec from "../workflow/NodeSpec.ts"
import * as Recipe from "../workflow/Recipe.ts"
import { all } from "./Models.ts"

/** Of skills with one name, the last. */
const named = (skills: ReadonlyArray<Skill.Skill>): ReadonlyArray<Skill.Skill> =>
  Record.values(Record.fromIterableBy(skills, (skill) => skill.frontmatter.name))

const listed = (skill: Skill.Skill, key: "model-files" | "clip-type" | "makes"): ReadonlyArray<string> =>
  Option.match(Record.get(skill.frontmatter.metadata ?? {}, key), {
    onNone: () => [],
    onSome: (text) =>
      Array.filter(
        Array.map(String.split(text, ","), (part) => String.trim(part)),
        (part) => String.isNonEmpty(part)
      )
  })

// `krea2_turbo_fp8`, `Krea-2 Turbo` and `krea 2` all begin with the words `krea` and `2`.
// A number keeps the letters after it, so `ltx-2.3-22b` is not version 2.3.22. The `4` of
// `Q4_K_M`, at the end of a GGUF file's name, is no version either.
const words = (name: string): ReadonlyArray<string> =>
  Array.map(
    Array.fromIterable(
      String.matchAll(
        String.replace(String.toLowerCase(name), /(?<!\p{L})i?q\d(?:_[a-z\d]+)*$/u, "gguf"),
        /\p{L}+|\d+\p{L}*/gu
      )
    ),
    ([word]) => word
  )

// How many words of a name a skill covers.
const fit = (skill: Skill.Skill, name: ReadonlyArray<string>): number => {
  const own = words(skill.frontmatter.name)
  const starts = Array.map(listed(skill, "model-files"), (start) => words(start))
  return Math.max(
    0,
    ...Array.map(own.length === name.length ? [own, ...starts] : starts, (start) =>
      Array.every(start, (word, index) => word === name[index]) ? start.length : 0
    )
  )
}

/** Whether a model may be another version of the skill's, since their names begin with one word. */
const isOfFamily = (skill: Skill.Skill, model: string): boolean => {
  const [first] = words(modelName(model))
  return Array.some(listed(skill, "model-files"), (start) => {
    const [own] = words(start)
    return own === first
  })
}

/**
 * The skill with this name, which is also its folder's.
 *
 * **Example** (Finding a skill by its name)
 *
 * ```ts import.meta.vitest
 * import { Option } from "effect"
 * import * as Skills from "effect-comfy/skills"
 *
 * Skills.byName("krea-2") // => Option.some(Skills.krea2)
 * Skills.byName("krea-9") // => Option.none()
 * ```
 *
 * @since 0.0.17
 * @category lookup
 */
export const byName = (name: string, skills: ReadonlyArray<Skill.Skill> = all): Option.Option<Skill.Skill> =>
  Array.findLast(skills, (skill) => skill.frontmatter.name === name)

/**
 * The skill for a model, by the name of its file or the name that a partner node gives
 * it. Folders, the file's ending, capitals and separators do not count. When several
 * skills fit, the one that covers more of the name is meant: `minimax_h3_image` is MiniMax
 * H3 Image, not MiniMax H3, and `minimax_h3_image_2` is neither.
 *
 * **Example** (Finding the skill for a model)
 *
 * ```ts import.meta.vitest
 * import { Option } from "effect"
 * import * as Skills from "effect-comfy/skills"
 *
 * Skills.forModel("krea2_turbo_fp8_scaled.safetensors") // => Option.some(Skills.krea2)
 * Skills.forModel("Krea 2 Medium") // => Option.some(Skills.krea2)
 * Skills.forModel("krea2.5_turbo.safetensors") // => Option.none()
 * ```
 *
 * @since 0.0.17
 * @category lookup
 */
export const forModel = (model: string, skills: ReadonlyArray<Skill.Skill> = all): Option.Option<Skill.Skill> => {
  const name = words(modelName(model))
  const fits = Array.map(named(skills), (skill) => ({ skill, covers: fit(skill, name) }))
  const most = Math.max(0, ...Array.map(fits, ({ covers }) => covers))
  // A number after the words it covers is another version: `krea2.5` is not `krea 2`.
  const isOther = Option.exists(Array.get(name, most), (word) => /^\d+$/.test(word))
  const best = isOther ? [] : Array.filter(fits, ({ covers }) => covers > 0 && covers === most)
  return best.length === 1 ? Option.map(Array.head(best), ({ skill }) => skill) : Option.none()
}

/**
 * The skills for these models, such as all that a ComfyUI has. Each is there once, in the
 * order of `skills`, and models without a skill are left out.
 *
 * **Example** (Finding what a ComfyUI can draw with)
 *
 * ```ts import.meta.vitest
 * import * as Skills from "effect-comfy/skills"
 *
 * const files = ["krea2_turbo.safetensors", "ideogram_4.6.safetensors", "krea2_raw.safetensors", "sd15.safetensors"]
 *
 * Skills.forModels(files) // => [Skills.ideogram4, Skills.krea2]
 * ```
 *
 * @since 0.0.17
 * @category lookup
 */
export const forModels = (
  models: ReadonlyArray<string>,
  skills: ReadonlyArray<Skill.Skill> = all
): ReadonlyArray<Skill.Skill> => {
  const found = Array.getSomes(Array.map(models, (model) => forModel(model, skills)))
  return Array.filter(named(skills), (skill) => Array.some(found, (each) => each === skill))
}

/**
 * What to tell a language model that is to write with a skill: its instructions, then
 * the text of its files.
 *
 * Many a maker's skill is for a coding agent, which opens the files as it needs them. A
 * language model alone cannot, so it gets them all at once, and is told that it cannot
 * run or ask anything either. For a skill without files it is the `instructions`.
 *
 * **Example** (Writing with a maker's own skill)
 *
 * ```ts import.meta.vitest
 * import { Effect, String } from "effect"
 * import { Skill } from "effect/ai"
 * import * as Skills from "effect-comfy/skills"
 *
 * // As `npx skills add` puts it on your disk.
 * const theirs = await Effect.runPromise(
 *   Skill.fromFiles({
 *     "SKILL.md": "---\nname: theirs\ndescription: Theirs.\n---\n\nFollow `references/guide.txt`.",
 *     "references/guide.txt": "Begin with the light."
 *   })
 * )
 *
 * String.includes(Skills.systemMessage(theirs), "Begin with the light.") // => true
 * Skills.systemMessage(Skills.krea2) === Skills.krea2.instructions // => true
 * ```
 *
 * @since 0.0.17
 * @category writing
 */
export const systemMessage = (skill: Skill.Skill): string => {
  const files = Array.filter(Record.toEntries(skill.files), (file): file is [path: string, text: string] =>
    Predicate.isString(file[1])
  )
  return files.length === 0
    ? skill.instructions
    : Array.join(
        [
          skill.instructions,
          ...Array.map(files, ([path, text]) => `<file path="${path}">\n${text}\n</file>`),
          "You cannot open files, run anything or ask a question here. The files that the instructions name are the ones above. Answer with the finished prompt alone: no Markdown fence around it, and nothing before or after it."
        ],
        "\n\n"
      )
}

/** The one thing they all are, if they are. */
const only = <A>(found: ReadonlyArray<A>): Option.Option<A> => {
  const [first, ...others] = found
  return first !== undefined && Array.every(others, (other) => other === first) ? Option.some(first) : Option.none()
}

const textsOf = (
  workflow: ApiWorkflow.ApiWorkflow,
  read: (node: ApiWorkflow.ApiNode) => Option.Option<unknown>
): ReadonlyArray<string> =>
  Array.filter(Array.getSomes(Array.map(Record.values(workflow), (node) => read(node))), (text) =>
    Predicate.isString(text)
  )

// Loops and nodes of someone's own can hide from `Recipe` which model draws. The files
// that are loaded to draw with are in the workflow all the same.
const loaded = (workflow: ApiWorkflow.ApiWorkflow): ReadonlyArray<string> =>
  textsOf(workflow, ({ inputs }) =>
    Option.orElse(Record.get(inputs, "unet_name"), () => Record.get(inputs, "ckpt_name"))
  )

// A `CLIPLoader` is told which model it is to encode for.
const clipTypes = (workflow: ApiWorkflow.ApiWorkflow): ReadonlyArray<string> =>
  textsOf(workflow, ({ class_type: classType, inputs }) =>
    String.includes(classType, "CLIPLoader") ? Record.get(inputs, "type") : Option.none()
  )

const has = (workflow: ApiWorkflow.ApiWorkflow, classType: RegExp): boolean =>
  Record.some(workflow, (node) => classType.test(node.class_type))

type Specs = Readonly<Record<string, NodeSpec.NodeSpec>>

// A model that is to change a picture is given it with the text, or as a reference. A
// language model that looks at one (`TextGenerateV2`) and a picture to begin the noise
// from or to take the outlines of do not count: the prompt still tells of a whole picture.
const isGivenPicture = (workflow: ApiWorkflow.ApiWorkflow, specs: Specs): boolean =>
  Record.some(workflow, ({ class_type: classType, inputs }) => {
    const takes = (name: RegExp) =>
      Record.some(inputs, (value, input) => name.test(input) && Option.isSome(ApiWorkflow.followLink(workflow, value)))
    const isPartner = Option.exists(
      Record.get(specs, classType),
      ({ apiNode, outputs }) => apiNode === true && Array.some(outputs, ({ type }) => type === "IMAGE")
    )
    return (
      (/Reference\w*(?:Latent|Images)$/.test(classType) && takes(/latent|image/)) ||
      ((isPartner || /^TextEncode|Conditioning$/.test(classType)) && takes(/(?:^|\.)images?(?:_?\d+)?$/))
    )
  })

const makesVideo = (workflow: ApiWorkflow.ApiWorkflow): boolean =>
  has(workflow, /(?:save|create|preview).*(?:video|webm|animated)|video.*(?:save|combine)/i)

/** What a workflow makes, in the words of `makes`. None when it shows both or neither. */
const madeBy = (workflow: ApiWorkflow.ApiWorkflow, specs: Specs): Option.Option<string> => {
  const isVideo = makesVideo(workflow)
  return has(workflow, /^(?:Save|Preview)Image/) === isVideo
    ? Option.none()
    : Option.some(isVideo ? "video" : isGivenPicture(workflow, specs) ? "edit" : "image")
}

/**
 * The skill for the model that makes a workflow's picture or video, as `Recipe` finds it.
 * Models that work on it one after the other all have to lead to the same skill, and the
 * skill has to be for what the workflow makes: one for videos is not for a workflow that
 * saves a picture, and one for pictures is not for a workflow that changes a given one.
 *
 * When no model's name leads to one, as with someone's own finetune, the `type` of the
 * workflow's `CLIPLoader` tells, unless the name is that of another version.
 *
 * It reads what ComfyUI runs, the API format: `EditorWorkflow.toApi` turns a workflow in
 * the editor's format into it. Partner nodes, whose models run elsewhere, are found only
 * with ComfyUI's `specs`.
 *
 * **Example** (Finding the skill for a workflow)
 *
 * ```ts import.meta.vitest
 * import { Option } from "effect"
 * import * as Skills from "effect-comfy/skills"
 * import { Samples } from "effect-comfy/testing"
 *
 * // It draws with Stable Diffusion 1.5, which has no skill.
 * Skills.forWorkflow(Samples.txt2img) // => Option.none()
 * ```
 *
 * @since 0.0.17
 * @category lookup
 */
export const forWorkflow = (
  workflow: ApiWorkflow.ApiWorkflow,
  options: {
    readonly skills?: ReadonlyArray<Skill.Skill> | undefined
    readonly specs?: Specs | undefined
  } = {}
): Option.Option<Skill.Skill> => {
  const skills = named(options.skills ?? all)
  const specs = options.specs ?? {}
  const { models } = Recipe.make(workflow, specs)
  // One model draws a picture and another moves it, perhaps on a server: each has a prompt of its own.
  if (models.length === 0 && has(workflow, /^SaveImage/) && makesVideo(workflow)) {
    return Option.none()
  }
  const names = models.length > 0 ? models : loaded(workflow)
  const found = Array.map(names, (name) => forModel(name, skills))
  const byType = () =>
    Option.flatMap(only(clipTypes(workflow)), (type) =>
      only(
        Array.filter(
          skills,
          (skill) =>
            Array.contains(listed(skill, "clip-type"), type) && !Array.some(names, (name) => isOfFamily(skill, name))
        )
      )
    )
  const skill = Array.some(found, (each) => Option.isSome(each))
    ? Option.flatMap(Option.all(found), (each) => only(each))
    : byType()
  const made = madeBy(workflow, specs)
  return Option.filter(skill, (each) => {
    const makes = listed(each, "makes")
    return makes.length === 0 || Option.isNone(made) || Array.contains(makes, made.value)
  })
}

/**
 * The skill for the model that suits a request best, as a `DecisionModel` sees it. It
 * reads what each skill's description says of its model and nothing else, so choose among
 * the models you have: `forModels` gives those. Of several that suit it as well, the first
 * is meant.
 *
 * With one skill to choose from nobody is asked, and with none there is none.
 *
 * `LanguageDecisionModel` makes any `LanguageModel` one that decides.
 *
 * **Example** (Choosing a model for a request)
 *
 * ```ts import.meta.vitest
 * import { Effect, Option } from "effect"
 * import { DecisionModel } from "effect/ai"
 * import * as Skills from "effect-comfy/skills"
 *
 * // Stands in for a real one, such as `OpenAiDecisionModel`.
 * const model = DecisionModel.make({
 *   decide: () =>
 *     Effect.succeed({
 *       answers: { model: { _tag: "Classify", label: "ideogram-4", probabilities: { "ideogram-4": 1, "krea-2": 0 } } },
 *       usage: { inputTokens: undefined, outputTokens: undefined }
 *     })
 * })
 *
 * const chosen = Skills.choose("a poster that says HARBOR JAZZ", [Skills.ideogram4, Skills.krea2])
 *
 * await Effect.runPromise(
 *   Effect.provideServiceEffect(chosen, DecisionModel.DecisionModel, model)
 * ) // => Option.some(Skills.ideogram4)
 * ```
 *
 * @since 0.0.17
 * @category choosing
 */
export const choose = Effect.fnUntraced(function* (
  request: string,
  skills: ReadonlyArray<Skill.Skill> = all
): Effect.fn.Return<Option.Option<Skill.Skill>, AiError.AiError, DecisionModel.DecisionModel> {
  const candidates = named(skills)
  if (candidates.length < 2) {
    return Array.head(candidates)
  }
  const { answers } = yield* DecisionModel.decide(
    Decision.make({
      input: Schema.Struct({ request: Schema.String }),
      decisions: {
        model: Decision.classify({
          instructions:
            "Which model should make what the request asks for? It asks for a video when it says so, gives a length in seconds, or has speech, sound or a moving camera in it: then take a video model. Otherwise take a picture model. Of those, take the one that is said to be good at what this request needs most. When none is, take the first of them.",
          criteria: Record.fromIterableWith(candidates, ({ frontmatter }) => [
            frontmatter.name,
            frontmatter.description
          ])
        })
      }
    }),
    { input: { request } }
  )
  return byName(answers.model.label, candidates)
})
