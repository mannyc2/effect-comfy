/**
 * The skills in `skills/<model>/`, and every file that is made of them.
 *
 * A model's folder holds its `SKILL.md`, and the `LICENSE` of the text it was taken
 * from, if it was. Its header is all that anything else knows of the model.
 */
import { Array, Data, Effect, FileSystem, Option, Order, Path, Record, String } from "effect"
import { Skill } from "effect/ai"

/** The skill that holds all the others, for a coding agent. It is made of them. */
export const allInOne = "comfyui-prompts"

export interface ModelSkill {
  readonly name: string
  readonly markdown: string
  readonly skill: Skill.Skill
  /** The license of those whose words it has. Without one, the words are ours. */
  readonly license: Option.Option<string>
}

/** What is wrong with a model's folder. */
export class SkillFault extends Data.TaggedError("SkillFault")<{ readonly folder: string; readonly reason: string }> {
  override get message(): string {
    return `skills/${this.folder}: ${this.reason}`
  }
}

/** A line of the header's `metadata`. */
const fact = ({ skill }: ModelSkill, key: string): Option.Option<string> =>
  Record.get(skill.frontmatter.metadata ?? {}, key)

const factOr = (model: ModelSkill, key: string, otherwise = ""): string =>
  Option.getOrElse(fact(model, key), () => otherwise)

// How a description begins. What follows the model's name says what sort of model it is and when to use the skill.
const titled = /^Write a prompt for ([^,]+), /u

const title = ({ name, skill }: ModelSkill): string =>
  Option.getOrElse(
    Option.flatMap(String.match(skill.frontmatter.description, titled), ([, found]) => Option.fromUndefinedOr(found)),
    () => name
  )

const needed = ["version", "since", "model-files", "makes", "writes", "source"]

const check = (model: ModelSkill): Effect.Effect<ModelSkill, SkillFault> => {
  const fault = (reason: string) => new SkillFault({ folder: model.name, reason })
  const missing = Array.filter(needed, (key) => Option.isNone(fact(model, key)))
  if (model.skill.frontmatter.name !== model.name) {
    return fault(`its header calls it ${model.skill.frontmatter.name}`)
  }
  if (missing.length > 0) {
    return fault(`its header's metadata lacks ${Array.join(missing, ", ")}`)
  }
  if (!titled.test(model.skill.frontmatter.description)) {
    return fault('its description does not begin with "Write a prompt for <the model>, "')
  }
  // A model is said to be good at something only where someone has shown it.
  if (
    String.includes(model.skill.frontmatter.description, ". Good ") !==
    String.startsWith(factOr(model, "good-at-source"), "https://")
  ) {
    return fault(
      'it needs a good-at-source, the address that shows it, exactly when its description says "Good at ..."'
    )
  }
  // `source` is an address when the words come from there, and says so when they are ours.
  if (String.startsWith(factOr(model, "source"), "https://") !== Option.isSome(model.license)) {
    return fault(
      "it needs a LICENSE file exactly when its source is an address, which says that its words come from there"
    )
  }
  return Effect.succeed(model)
}

/** Every model's skill, by name. */
export const read = Effect.fnUntraced(function* (root: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const names = Array.filter(yield* fs.readDirectory(path.join(root, "skills")), (name) => name !== allInOne)
  return yield* Effect.forEach(
    Array.sort(names, Order.String),
    Effect.fnUntraced(function* (name: string) {
      const markdown = yield* fs.readFileString(path.join(root, "skills", name, "SKILL.md"))
      const license = path.join(root, "skills", name, "LICENSE")
      return yield* check({
        name,
        markdown,
        skill: yield* Skill.fromFiles({ "SKILL.md": markdown }),
        license: (yield* fs.exists(license)) ? Option.some(yield* fs.readFileString(license)) : Option.none()
      })
    })
  )
})

// -----------------------------------------------------------------------------
// What is made of them
// -----------------------------------------------------------------------------

const lines = (...parts: ReadonlyArray<string>): string => Array.join(parts, "\n")

/** `qwen-image-2-1` as a name in code: `qwenImage21`. */
const constantName = (name: string): string =>
  Array.join(
    Array.map(String.split(name, "-"), (part, index) => (index === 0 ? part : String.capitalize(part))),
    ""
  )

const templateLiteral = (text: string): string => `\`${String.replace(text, /[\\`]|\$\{/gu, "\\$&")}\``

const origin = (model: ModelSkill): string =>
  Option.isSome(model.license)
    ? `Its words are from ${factOr(model, "source")} (${model.skill.frontmatter.license}).`
    : factOr(model, "source")

/** How to write with the skill of the model's maker, when its text cannot be here. */
const makersSkill = (model: ModelSkill): ReadonlyArray<string> =>
  Option.match(fact(model, "makers-skill"), {
    onNone: () => [],
    onSome: (added) => [
      " *",
      " * Its maker has a skill too. To write with that one, as it is:",
      " *",
      " * ```sh",
      ` * npx skills add ${added}`,
      ` * comfy write-prompt "a fox on a frozen lake" --for .claude/skills/${Array.lastNonEmpty(String.split(added, " "))}`,
      " * ```",
      " *",
      " * `--model` or `--clip` names the language model that writes."
    ]
  })

const module = (models: ReadonlyArray<ModelSkill>): string =>
  lines(
    "/**",
    " * The skill of every model, as `skills/<model>/SKILL.md` has it. `bun run skills:update` writes this file.",
    " *",
    " * @since 0.0.17",
    " */",
    'import { Effect } from "effect"',
    'import { Skill } from "effect/ai"',
    "",
    'const read = (markdown: string): Skill.Skill => Effect.runSync(Skill.fromFiles({ "SKILL.md": markdown }))',
    "",
    ...Array.flatMap(models, (model) => [
      "/**",
      ` * ${model.skill.frontmatter.description}`,
      " *",
      ` * ${origin(model)}`,
      ...makersSkill(model),
      " *",
      ` * @since ${factOr(model, "since")}`,
      " * @category skills",
      " */",
      `export const ${constantName(model.name)}: Skill.Skill = /*#__PURE__*/ read(${templateLiteral(model.markdown)})`,
      ""
    ]),
    "/**",
    " * Every skill above.",
    " *",
    " * @since 0.0.17",
    " * @category skills",
    " */",
    "export const all: ReadonlyArray<Skill.Skill> = [",
    Array.join(
      Array.map(models, ({ name }) => `  ${constantName(name)}`),
      ",\n"
    ),
    "]",
    ""
  )

const rule = String.repeat("-", 80)

/** Whose words the skills have, and each license they are under, once. */
const notice = (models: ReadonlyArray<ModelSkill>): string => {
  const taken = Array.flatMap(models, (model) =>
    Option.match(model.license, { onNone: () => [], onSome: (license) => [{ model, license: String.trim(license) }] })
  )
  // Copies of one license differ in how their lines are indented and broken.
  const byLicense = Record.values(Array.groupBy(taken, ({ license }) => String.replace(license, /\s+/gu, " ")))
  return lines(
    "effect-comfy is under the MIT license. These of its prompt skills have words of others, under their licenses,",
    "which follow the list.",
    "",
    ...Array.flatMap(taken, ({ model }) => [
      `${model.name} (${model.skill.frontmatter.license})`,
      `  From ${factOr(model, "source")}`,
      `  ${Option.match(fact(model, "adapted"), { onNone: () => "Unchanged.", onSome: (how) => `Changed: ${how}` })}`,
      ""
    ]),
    ...Array.flatMap(byLicense, (same) => [
      rule,
      `The license of ${Array.join(
        Array.map(same, ({ model }) => model.name),
        ", "
      )}`,
      rule,
      "",
      same[0].license,
      ""
    ])
  )
}

const row = (...cells: ReadonlyArray<string>): string => `| ${Array.join(cells, " | ")} |`

const quoted = (names: string): string =>
  Array.join(
    Array.map(String.split(names, ","), (name) => `\`${String.trim(name)}\``),
    ", "
  )

const forAgents = (models: ReadonlyArray<ModelSkill>): string =>
  lines(
    "---",
    `name: ${allInOne}`,
    `description: Write the prompt of a ComfyUI workflow in the form its model reads, which differs from model to model. Use it before you write or improve a prompt for a picture or a video in ComfyUI. Covers ${Array.join(
      Array.map(models, (model) => title(model)),
      "; "
    )}.`,
    "license: MIT, and those in NOTICE",
    "metadata:",
    '  version: "1"',
    "---",
    "",
    "# Prompts for the models of ComfyUI",
    "",
    "Every model was trained on prompts of one form: plain prose, film terms, named fields, or JSON with a place for each thing. Find out which model the workflow uses, read the reference for it, and write the prompt as it says.",
    "",
    "## 1. Find the model",
    "",
    "Look for the node that loads the model that makes the picture or video:",
    "",
    '- In the API format (`{"3": {"class_type": ...}}`) it is `unet_name` of a `UNETLoader` or `ckpt_name` of a `CheckpointLoaderSimple`.',
    "- In the editor's format (`nodes` and `links`) the file's name is in that loader's `widgets_values`, often in a subgraph under `definitions`.",
    "- A PNG that ComfyUI saved holds its workflow in the text chunks `prompt` and `workflow`.",
    "- A partner node, which runs a model on its maker's servers, names it in its `model` input or its title.",
    "",
    "A LoRA, a VAE, an upscaler and a text encoder are not the model.",
    "",
    "Then find its row. Compare the file's name with the second column word by word, from the beginning. Capitals, `-`, `_`, `.` and spaces do not count, so `krea2_turbo_fp8.safetensors` begins with `krea 2`. A number that goes on is another version: `krea2.5` is not `krea 2`. When several rows fit, the one with the most words is right.",
    "",
    "When no name fits, as with someone's own finetune, compare the `type` of the workflow's `CLIPLoader` with the third column.",
    "",
    "When that fits nothing either, there is no reference for the model. Do not take the one of a similar model. Say so, and write clear prose that keeps to the request.",
    "",
    "The references are for whole pictures and videos. A model that is given a picture to change (`TextEncodeQwenImage21` with an image, `ReferenceLatent`, a partner node named `Edit`) reads what to change instead: say that in plain sentences, and what stays as it is.",
    "",
    row("Reference", "Model file begins with", "`CLIPLoader` type", "Makes", "Prompt is"),
    row("---", "---", "---", "---", "---"),
    ...Array.map(models, (model) =>
      row(
        `[${title(model)}](references/${model.name}.md)`,
        quoted(factOr(model, "model-files")),
        Option.match(fact(model, "clip-type"), { onNone: () => "", onSome: (type) => quoted(type) }),
        factOr(model, "makes"),
        factOr(model, "writes")
      )
    ),
    "",
    "## 2. Write the prompt",
    "",
    "Read only that reference. It speaks to the one who writes the prompt, so follow it as your own instructions, with what the user asked for as the request. Put exactly the text it tells you to answer with into the workflow, in the node that takes the prompt, and nothing around it.",
    "",
    "For several pictures, write a new prompt for each.",
    ""
  )

/** Every file that is made of the skills, by its path in the repo. */
export const render = (models: ReadonlyArray<ModelSkill>): Readonly<Record<string, string>> => ({
  "packages/effect-comfy/src/skills/Models.ts": module(models),
  "packages/effect-comfy/NOTICE": notice(models),
  [`skills/${allInOne}/SKILL.md`]: forAgents(models),
  [`skills/${allInOne}/NOTICE`]: notice(models),
  ...Record.fromEntries(
    Array.map(models, ({ name, skill }) => [
      `skills/${allInOne}/references/${name}.md`,
      `${String.trim(skill.instructions)}\n`
    ])
  )
})
