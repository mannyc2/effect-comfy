/** A run of a recipe with what you set in it: where it goes, and how the page's stand-in for ComfyUI is to play it. */
import { Array, Number, Option, Order, Record } from "effect"
import { fitOf, type Gpu } from "../data/Gpus.ts"
import type { RecipePage } from "../data/RecipePage.ts"
import type { Changes } from "../engine/changes.ts"
import { subjectOf } from "../estimate/settings.ts"
import type { Plan, Subject } from "../run/Heard.ts"
import { type Moment, rateOf, type Recording } from "../run/Recording.ts"
import type { Result } from "../viewer/world.ts"
import type { Setup } from "./Setup.ts"

const whole = (value: number | undefined, otherwise: number): number => Math.max(1, Math.round(value ?? otherwise))

/** One that can only be painted is, also if nobody finds its prompt. */
const paintingOf = ({ settings, workflow }: Setup, isAlone: boolean): Option.Option<Subject> => {
  const { prompt, seed } = subjectOf(workflow)
  const words = Option.map(prompt, ({ text }) => text)
  return Option.map(isAlone ? Option.orElseSome(words, () => "") : words, (text) => ({
    prompt: text,
    seed: Option.getOrElse(seed, () => 0),
    width: whole(settings.width, 1024),
    height: whole(settings.height, 1024),
    steps: whole(settings.steps, 20),
    // The painter's middle is that of a model that looks twice at each step.
    cfg: settings.compared === true ? (settings.guidance ?? 7) : 7
  }))
}

/** The picture, and the node that shows it. */
type Pictured = Pick<Result, "href" | "node">

const pictureOf = (result: Option.Option<Pictured>): string | null =>
  Option.getOrNull(
    Option.filter(
      Option.map(result, ({ href }) => href),
      (href) => href !== ""
    )
  )

const gib = (value: number): string => `${Number.round(value, 2).toFixed(2)} GiB`

/** What a run on this card fails with: the words that torch has for it. */
const failureOf = ({ cost }: Setup, recording: Recording, gpu: Gpu): Plan["fails"] => {
  const longest = Array.head(
    Array.sort(
      recording.spans,
      Order.mapInput(Order.flip(Order.Number), ({ from, to }: Recording["spans"][number]) => to - from)
    )
  )
  return fitOf(cost, gpu).fits
    ? null
    : Option.getOrNull(
        Option.map(longest, ({ node }) => ({
          node,
          message: `CUDA out of memory. Tried to allocate ${gib(cost.memory - gpu.memory)}. GPU 0 has a total capacity of ${gib(gpu.memory)}.`
        }))
      )
}

export const planOf = ({
  at,
  changes,
  from,
  gpu,
  page: { recipe },
  recording,
  result,
  setup
}: {
  readonly page: { readonly recipe: Pick<RecipePage["recipe"], "task"> }
  readonly setup: Setup
  readonly changes: Changes
  readonly recording: Recording
  readonly from: Moment
  readonly gpu: Gpu
  /** Someone's own ComfyUI, if it runs there. */
  readonly at: string | null
  readonly result: Option.Option<Pictured>
}): Plan => ({
  workflow: setup.workflow,
  at,
  recording,
  from,
  rate: rateOf(recording),
  result: Option.getOrNull(Option.map(result, ({ node }) => node)),
  picture: pictureOf(result),
  // One that someone opened can come without a picture, and then there is nothing else to show.
  paint:
    recipe.task !== "image" || (Record.isEmptyRecord(changes) && pictureOf(result) !== null)
      ? null
      : Option.getOrNull(paintingOf(setup, pictureOf(result) === null)),
  fails: failureOf(setup, recording, gpu)
})
