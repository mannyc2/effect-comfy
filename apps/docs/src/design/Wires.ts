/** Every type that has a color, as a wire from its name to what runs through it. */
import { Array, Option, Record } from "effect"
import type { Html } from "effect/ui/html"
import { wires } from "./stylesheet.ts"

const carries: Readonly<Record<string, string>> = {
  MODEL: "the network that draws",
  CLIP: "what reads a prompt",
  VAE: "turns latents into pictures, and back",
  CONDITIONING: "a prompt, once it is read",
  LATENT: "a picture while it is being made",
  IMAGE: "a picture",
  MASK: "which part of a picture is meant",
  CLIP_VISION: "what reads a picture",
  CONTROL_NET: "holds a drawing to an outline or a depth"
}

const near = 30
const far = 46
const width = 260

export const Wires = <M>(h: Html.H<M>) => {
  const height = far * wires.length
  const first = (height - near * wires.length) / 2
  const from = (index: number) => first + near * (index + 0.5)
  const to = (index: number) => far * (index + 0.5)
  return h.div
    .class("loom canvas-scope")
    .style({ "--near": `${near}px`, "--far": `${far}px`, "--first": `${first}px`, "--height": `${height}px` })
    .children(
      h.ul
        .class("loom-types")
        .children(Array.map(wires, ([type]) => h.li.key(type).attr("data-wire", type).children(type))),
      h.svg
        .class("loom-wires")
        .attrs({ viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: "none", fill: "none", "aria-hidden": "true" })
        .children(
          Array.map(wires, ([type], index) =>
            h.path.key(type).attrs({
              "data-wire": type,
              d: `M0 ${from(index)}C${width * 0.45} ${from(index)} ${width * 0.55} ${to(index)} ${width} ${to(index)}`
            })
          )
        ),
      h.ul.class("loom-carries").children(
        Array.map(wires, ([type]) =>
          h.li
            .key(type)
            .attr("data-wire", type)
            .children(Option.getOrElse(Record.get(carries, type), () => ""))
        )
      )
    )
}
