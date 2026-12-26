/** What to do about a run that broke, under what ComfyUI said. */
import { Array, Option, String } from "effect"
import type { Html } from "effect/ui/html"
import { shortOf } from "../comfy/address.ts"
import type { Server } from "../comfy/Server.ts"
import type { Recipe } from "../data/Collection.ts"
import { fitOf, type Gpu } from "../data/Gpus.ts"
import type { RecipePage } from "../data/RecipePage.ts"
import { DocsRoute } from "../routes.ts"
import type { Broke } from "../run/Run.ts"

/** What is left to do when ComfyUI didn't do what the page asked. */
const afterRequest = ({ isLost, type }: Broke, yours: Server | undefined): string => {
  if (yours === undefined) {
    return "Try it once more."
  }
  if (!isLost) {
    return "The terminal that ComfyUI runs in may say more."
  }
  const silent = type === "ComfyUnreachable" ? `Nothing answers at ${shortOf(yours.address)} now. ` : ""
  return `${silent}If the run had started, it may go on there without this page. Once ComfyUI answers, run this again: the page follows the run that is there, and starts a new one only if there is none.`
}

/** Something like it that has enough memory. One with the same model may well not have, unless someone tried. */
export const smallerThan = (
  recipe: Recipe,
  near: RecipePage["near"],
  gpu: Gpu
): Option.Option<RecipePage["near"][number]> =>
  Array.findFirst(
    near,
    ({ recipe: { cost, family, task } }) =>
      task === recipe.task &&
      fitOf(cost, gpu).fits &&
      (cost.measured !== undefined || family === undefined || family !== recipe.family)
  )

const Smaller = <M>(h: Html.H<M>, { gpu, near, recipe }: Pick<RecipePage, "near" | "recipe"> & { readonly gpu: Gpu }) =>
  Option.match(smallerThan(recipe, near, gpu), {
    onNone: () => ["We know of nothing like it that runs on this card."],
    onSome: ({ recipe: { cost, id, title } }) => [
      h.a.attr("href", DocsRoute.Recipe.href({ params: { id } })).children(title),
      cost.memory <= gpu.memory
        ? ` is like it, and should fit: it uses ${Math.ceil(cost.memory)} GB.`
        : " is like it, and should run on this card, with a part of the model waiting outside."
    ]
  })

export const Broken = <M>(
  h: Html.H<M>,
  options: Pick<RecipePage, "near" | "recipe"> & {
    readonly gpu: Gpu
    readonly broke: Broke
    readonly yours: Server | undefined
  }
) => {
  const { broke, yours } = options
  const { type } = broke
  const words = h.p.class("broken")
  return String.includes(type, "OutOfMemory")
    ? words.children(
        ...Smaller(h, options),
        " In your program, ",
        h.code("ComfyError.isOutOfMemory(error)"),
        " tells this error from the others."
      )
    : type === "PromptValidationError"
      ? words.children(
          "ComfyUI checks a workflow before it runs any of it. In your program, ",
          h.code("ComfyPreflight.check(workflow)"),
          " finds this before you send it."
        )
      : type === "ComfyUnreachable" || type === "ErrorStatus" || type === "InvalidAnswer"
        ? words.children(afterRequest(broke, yours))
        : type === "RunInterrupted"
          ? words.children("Someone stopped it in ComfyUI.")
          : type === "PromptNotFound"
            ? words.children("It was taken out of the queue, or ComfyUI started again. Run it once more.")
            : type === "DidNotLoad"
              ? null
              : words.children(
                  "In your program this is a ",
                  h.code("RunFailed"),
                  ", with the node that raised it and what Python said. ",
                  h.code("GetJob"),
                  " has the traceback."
                )
}
