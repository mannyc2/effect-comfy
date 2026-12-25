/** Something is on its way: a pulse that runs along a wire, and the words for what it is. */
import type { Html } from "effect/ui/html"

/** The wire on its own, for a part that says elsewhere what it waits for. */
export const Wire = <M>(h: Html.H<M>) => h.span.class("busy-wire").attr("aria-hidden", "true")

/**
 * It is there before the wait begins, with no words, since a page is only
 * read aloud where something changes in a place that was there before.
 */
export const Busy = <M>(
  h: Html.H<M>,
  options: {
    /** What goes on, such as `Reading the file`. Nothing goes on without it. */
    readonly words: string | undefined
  }
) =>
  h.span
    .class("busy")
    .attr("role", "status")
    .children(options.words !== undefined && Wire(h), options.words)
