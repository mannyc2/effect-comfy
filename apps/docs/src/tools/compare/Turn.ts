/**
 * What turns one workflow into the other: a slider with what each of them
 * makes at its ends. In the middle, both are there.
 */
import { Option, Predicate } from "effect"
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Slider } from "effect/ui/kit"

/** The places where it stays when someone lets go. */
export const stops = { a: 0, both: 0.5, b: 1 } as const
export type Stop = keyof typeof stops

export const nearest = (share: number): Stop => (share < 0.25 ? "a" : share > 0.75 ? "b" : "both")

// So small a step that only a key makes one.
const step = 0.001

/** Where someone gets to who lets go here, or who pressed a key that moved it one step from where it was. */
export const landing = (from: Stop, share: number): Stop => {
  const moved = share - stops[from]
  return Math.abs(Math.abs(moved) - step) < step / 10
    ? nearest(stops[from] + Math.sign(moved) * 0.5)
    : nearest(share)
}

export interface End<M> {
  readonly title: string
  /** What tells it from the other, in a few words. */
  readonly says: string
  readonly picture: View.Content<M>
}

const said: Readonly<Record<Stop, (a: string, b: string) => string>> = {
  a: (a) => `${a} alone`,
  both: () => "Both at once",
  b: (_, b) => `${b} alone`
}

export const Turn = <M>(
  h: Html.H<M>,
  options: {
    readonly a: End<M>
    readonly b: End<M>
    /** Where the slider is, and where it stays or is going to. */
    readonly share: number
    readonly stop: Stop
    readonly onMove: (share: number) => M
    readonly onLand: (stop: Stop) => M
  }
) => {
  const { a, b, onLand, onMove, share, stop } = options
  const End = (side: "a" | "b", { picture, says, title }: End<M>) =>
    h.button
      .key(side)
      .class("turn-end", `is-${side}`)
      .attrs({ type: "button", "aria-pressed": `${stop === side}` })
      .on("click", onLand(stop === side ? "both" : side))
      .children(
        h.span.class("turn-picture").children(picture),
        h.span.class("turn-words").children(h.strong(title), h.span(says))
      )
  return h.div
    .class("turn")
    .attrs({ role: "group", "aria-label": "From one to the other" })
    .style({ "--share": `${share}` })
    .children(
      End("a", a),
      Slider(h, {
        props: { value: share, min: 0, max: 1, step, largeStep: 0.5 },
        onEmit: {
          Moved: ({ value }) => (Predicate.isNumber(value) ? onMove(value) : undefined),
          Committed: ({ value }) => (Predicate.isNumber(value) ? onLand(landing(stop, value)) : undefined)
        },
        view: (slider) =>
          slider.root(h.div.class("turn-root")).children(
            slider.control(h.div.class("turn-control")).children(
              slider.track(h.div.class("turn-track")).children(
                h.span.class("turn-stop").style({ left: "50%" }),
                slider.thumb({
                  element: h.div.class("turn-thumb"),
                  input: h.input.attrs({
                    "aria-label": "How much of each",
                    "aria-valuetext": said[nearest(share)](a.title, b.title)
                  })
                })
              )
            )
          )
      }),
      End("b", b)
    )
}

export const stopOf = (show: "a" | "b" | undefined): Stop => Option.getOrElse(Option.fromUndefinedOr(show), () => "both" as const)
