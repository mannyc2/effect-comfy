/** A workflow that someone opened, as small as a stamp: the picture that came with it, or its canvas. */
import { Array } from "effect"
import type { Html } from "effect/ui/html"
import type { Card } from "../data/Opened.ts"

export const Glance = <M>(h: Html.H<M>, { map: { boxes, height, width, wires }, picture }: Card) =>
  picture === undefined
    ? h.svg
        .class("glance")
        .attrs({ viewBox: `0 0 ${width} ${height}`, "aria-hidden": "true" })
        .children(
          Array.map(wires, ({ color, path }, index) => h.path.key(`wire ${index}`).attrs({ d: path, stroke: color })),
          Array.map(boxes, ({ color, height: tall, width: wide, x, y }, index) =>
            h.rect
              .key(`${index}`)
              .attrs({ x: `${x}`, y: `${y}`, width: `${wide}`, height: `${tall}`, rx: "2", fill: color })
          )
        )
    : h.img.class("glance").attrs({ src: picture, alt: "" })
