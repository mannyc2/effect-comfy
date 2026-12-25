/** What to do about a run that broke, under what ComfyUI said. */
import { Array, Option, String } from "effect"
import type { Html } from "effect/ui/html"
import { shortOf } from "../comfy/address.ts"
import type { Server } from "../comfy/Server.ts"
import { fitOf, type Gpu } from "../data/Gpus.ts"
import type { RecipePage } from "../data/RecipePage.ts"
import { DocsRoute } from "../routes.ts"
import type { Broke } from "../run/Run.ts"

/** Something like it that has enough memory. */
const Smaller = <M>(h: Html.H<M>, { gpu, near, recipe }: Pick<RecipePage, "near" | "recipe"> & { readonly gpu: Gpu }) =>
  Option.match(
    Array.findFirst(
      near,
      ({ recipe: { coded, cost, task } }) => coded && task === recipe.task && fitOf(cost, gpu).fits
    ),
    {
      onNone: () => ["Nothing like it fits on this card either."],
      onSome: ({ recipe: { cost, id, title } }) => [
        h.a.attr("href", DocsRoute.Recipe.href({ params: { id } })).children(title),
        cost.memory <= gpu.memory
          ? ` is like it, and fits: it uses ${Math.ceil(cost.memory)} GB.`
          : " is like it, and runs on this card, with a part of the model waiting outside."
      ]
    }
  )

export const Broken = <M>(
  h: Html.H<M>,
  options: Pick<RecipePage, "near" | "recipe"> & {
    readonly gpu: Gpu
    readonly broke: Broke
    readonly yours: Server | undefined
  }
) => {
  const { type } = options.broke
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
      : type === "ComfyRequestError"
        ? words.children(
            options.yours === undefined
              ? "Try it once more."
              : `Nothing answers at ${shortOf(options.yours.address)} now. Start ComfyUI again, then run this once more.`
          )
        : type === "RunInterrupted"
          ? words.children("Someone stopped it in ComfyUI.")
          : words.children(
              "In your program this is a ",
              h.code("RunFailed"),
              ", with the node that raised it and ComfyUI’s own traceback."
            )
}
