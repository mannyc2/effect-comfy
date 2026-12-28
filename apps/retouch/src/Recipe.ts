/**
 * Which inputs of a workflow take the photo, the marked part, the words and the
 * seed. Any workflow that changes a marked part will do, since the app fills in
 * these inputs and leaves the rest as they are.
 *
 * @since 0.0.0
 */
import { Array, Option, Order, Schema, String } from "effect"
import { ComfySchema } from "effect-comfy"
import { NodeSpec, type Template } from "effect-comfy/workflow"

/**
 * The inputs, each by its address (`<nodeId>.<input>`).
 *
 * - `picture`: takes the photo, or the piece of it around the part.
 * - `mask`: takes the part as a picture, white where the model may paint. Null
 *   when the workflow reads it from the photo's own transparency, as ComfyUI's
 *   mask editor leaves it.
 * - `words`: what to change. Null when the workflow takes none.
 * - `seed`: what makes one try differ from the next. Null leaves it to ComfyUI.
 * - `count`: how many pictures one run makes. The app asks for one, so that each
 *   try can be seen, stopped and judged by itself. Null when the workflow makes
 *   one anyway.
 *
 * @since 0.0.0
 * @category models
 */
export const Recipe = Schema.Struct({
  picture: Schema.String,
  mask: Schema.NullOr(Schema.String),
  words: Schema.NullOr(Schema.String),
  seed: Schema.NullOr(Schema.String),
  count: Schema.NullOr(Schema.String)
})

/**
 * @since 0.0.0
 * @category models
 */
export type Recipe = typeof Recipe.Type

/**
 * What the page is told when it opens: the workflow to run and how to fill it
 * in. `pretend` is whether a pretend ComfyUI stands in for a real one.
 *
 * @since 0.0.0
 * @category models
 */
export const Setup = Schema.Struct({
  name: Schema.String,
  pretend: Schema.Boolean,
  source: ComfySchema.TemplateSource,
  recipe: Recipe
})

/**
 * @since 0.0.0
 * @category models
 */
export type Setup = typeof Setup.Type

type Parameter = Template.Parameter

const nameOf = ({ input, title }: Parameter) => String.toLowerCase(`${title ?? ""} ${input}`)

// The best of those that fit at all: the highest score, and the first of equals.
const best = (parameters: ReadonlyArray<Parameter>, score: (parameter: Parameter) => number) =>
  Option.map(
    Array.head(
      Array.sortBy(Order.mapInput(Order.flip(Order.Number), ([, points]: readonly [Parameter, number]) => points))(
        Array.filter(
          Array.map(parameters, (parameter) => [parameter, score(parameter)] as const),
          ([, points]) => points > 0
        )
      )
    ),
    ([parameter]) => parameter.address
  )

const isPicture = ({ spec }: Parameter) => NodeSpec.InputSpec.guards.Combo(spec) && spec.upload === "image"

const isMask = (parameter: Parameter) =>
  /mask|marked|\bpart\b/u.test(`${nameOf(parameter)} ${String.toLowerCase(parameter.classType)}`)

const maskScore = (parameter: Parameter) => (isPicture(parameter) && isMask(parameter) ? 1 : 0)

const pictureScore = (parameter: Parameter) =>
  !isPicture(parameter) || isMask(parameter)
    ? 0
    : /photo|product|source|input|original/u.test(nameOf(parameter))
      ? 3
      : /reference|style|swatch/u.test(nameOf(parameter))
        ? 1
        : 2

const wordsScore = (parameter: Parameter) => {
  if (!NodeSpec.InputSpec.guards.String(parameter.spec) || !parameter.spec.multiline) {
    return 0
  }
  const name = nameOf(parameter)
  return /negative/u.test(name) ? 1 : /change|edit|instruct|positive|prompt|words/u.test(name) ? 3 : 2
}

const seedScore = ({ input, spec }: Parameter) =>
  NodeSpec.InputSpec.guards.Int(spec) && /^(noise_)?seed$/u.test(input) ? 1 : 0

const countScore = ({ classType, input, spec }: Parameter) =>
  NodeSpec.InputSpec.guards.Int(spec) &&
  (input === "batch_size" || (classType === "RepeatLatentBatch" && input === "amount"))
    ? 1
    : 0

/**
 * The most likely inputs for each part of the job, or none when the workflow
 * takes no picture. Names decide: a node titled "Mask" or "Negative" is taken at
 * its word.
 *
 * @since 0.0.0
 * @category recipes
 */
export const guess = ({ parameters }: Pick<Template.Description, "parameters">): Option.Option<Recipe> =>
  Option.map(
    best(parameters, (parameter) => pictureScore(parameter)),
    (picture) => ({
      picture,
      mask: Option.getOrNull(best(parameters, (parameter) => maskScore(parameter))),
      words: Option.getOrNull(best(parameters, (parameter) => wordsScore(parameter))),
      seed: Option.getOrNull(best(parameters, (parameter) => seedScore(parameter))),
      count: Option.getOrNull(best(parameters, (parameter) => countScore(parameter)))
    })
  )
