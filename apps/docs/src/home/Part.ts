/** A part of the home page: one thing the library does, in a few words, with a figure that does it. */
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { ComesNear } from "./near.ts"

interface Options<M, R> {
  readonly id: string
  readonly title: string
  readonly words: string
  /** What the words are about, as code. */
  readonly code?: View.Content<M, R> | undefined
  /** A figure that is taller than wide stands beside the words. */
  readonly isBeside?: boolean
  /** What makes pictures is on the canvas, which goes from one side of the page to the other. */
  readonly isOnCanvas?: boolean
  readonly figure: View.Content<M, R>
}

export const Part = <M, R>(
  h: Html.H<M>,
  { code, figure, id, isBeside = false, isOnCanvas = false, title, words }: Options<M, R>
) =>
  h.section
    .class("part", isBeside && "is-beside", isOnCanvas && "is-on-canvas canvas-scope")
    .attrs({ id, "aria-labelledby": `${id}-title` })
    .onMount(ComesNear({ id }))
    .children(
      h.div.class("part-words").children(h.h2.attr("id", `${id}-title`).children(title), h.p(words), code),
      h.div.class("part-figure").children(figure)
    )
