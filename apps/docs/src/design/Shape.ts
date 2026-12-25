/** How high, how round and how far over the page things are, and how they move. */
import { Array, Schema, String } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { IconButton } from "../ui/IconButton.ts"
import { declaredFor, textOf } from "./stylesheet.ts"

const root = declaredFor(":root")
const pixels = (token: string): number => Number.parseFloat(textOf(root, token)) * 16

const heights = [
  ["--control-small", "In a bar"],
  ["--control", "In a form"],
  ["--control-large", "What a view is for"]
] as const
const corners = [
  ["--radius-small", "Buttons in a bar, and fields"],
  ["--radius", "Buttons, code, notices"],
  ["--radius-large", "Sheets, and boxes with files"]
] as const

export const Sizes = <M>(h: Html.H<M>) =>
  h.div.class("sizes").children(
    h.ul.class("sizes-heights").children(
      Array.map(heights, ([token, use]) =>
        h.li.key(token).children(
          h.span
            .class("size-bar")
            .style({ height: textOf(root, token) })
            .children(`${pixels(token)}`),
          h.span(use)
        )
      )
    ),
    h.ul.class("sizes-corners").children(
      Array.map(corners, ([token, use]) =>
        h.li.key(token).children(
          h.span
            .class("size-corner")
            .style({ borderTopLeftRadius: `calc(var(${token}) * 3)` })
            .children(`${Math.round(pixels(token) * 10) / 10}`),
          h.span(use)
        )
      )
    )
  )

const moves = [
  ["--quick", "What answers a press"],
  ["--move", "What crosses the canvas, for the eye to follow"]
] as const

/** The curve that all of it moves by, as time goes on from left to right. */
const curve = (ease: string): string => {
  const [a = 0, b = 0, c = 100, d = 100] = Array.map(
    Array.fromIterable(String.matchAll(ease, /[\d.]+/g)),
    ([part]) => Number.parseFloat(part) * 100
  )
  return `M0 100C${a} ${100 - b} ${c} ${100 - d} 100 0`
}

const Message = UiSchema.TaggedEnum({ ClickedPlay: {} })

export const Moves = Html.component({
  name: "Moves",
  model: Schema.Struct({ times: Schema.Int }),
  message: Message
}).make({
  init: () => ({ times: 0 }),
  update: { ClickedPlay: ($) => $.evolve({ times: $.model.times + 1 }) },
  view: (h, { times }) =>
    h.div.class("moves").children(
      h.svg
        .class("moves-curve")
        .attrs({ viewBox: "-4 -4 108 108", fill: "none", "aria-hidden": "true" })
        .children(
          h.path.key("ground").class("moves-ground").attr("d", "M0 0V100H100"),
          h.path.key("ease").attr("d", curve(textOf(root, "--ease")))
        ),
      h.ul.children(
        Array.map(moves, ([token, use]) =>
          h.li.key(token).children(
            h.span.class("move-track").children(
              h.span
                .key(`${times}`)
                .class("move-dot", times > 0 && "is-moving")
                .style({ "--time": `var(${token})` })
            ),
            h.span.children(h.code(textOf(root, token)), ` ${use}`)
          )
        )
      ),
      IconButton(h, { icon: "play", name: "Play them", onPress: Message.ClickedPlay() })
    )
})
