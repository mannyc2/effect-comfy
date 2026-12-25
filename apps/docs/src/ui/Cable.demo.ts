import { Array, Option } from "effect"
import { code, demo } from "../design/demo.ts"
import { oneOf } from "../design/knobs.ts"
import { Cable, Socket } from "./Cable.ts"

const wire = oneOf("wire", ["LATENT", "MODEL", "CLIP", "IMAGE"])
const nodes = [
  { wire: "MODEL", held: "model", name: "Load Checkpoint" },
  { wire: "CLIP", held: "clip", name: "Positive prompt" },
  { wire: "LATENT", held: "latent", name: "KSampler" },
  { wire: "IMAGE", held: "images", name: "Save Image" }
]

export const CableDemo = demo<Parameters<typeof Cable>[1]>({
  name: "Cable",
  says: "Runs from words to the thing they are about, in the color of what is in it. Both ends can move, by a scroll or on their own, and when it gets another end it swings there. Each page has one at most.",
  code: code`Cable(h, {
  from: "[data-words]",
  to: Option.some('[data-node="KSampler"]'),
  wire: ${wire}
})`,
  view: (h, { get, take }) =>
    h.div.class("demo-cable").children(
      h.p.class("demo-words").children(
        h.code
          .class("wired")
          .attr("data-wire", get(wire))
          .children(
            ...Array.map(
              Array.filter(nodes, (node) => node.wire === get(wire)),
              ({ held }) => held
            )
          ),
        h.span.attrs({ "data-words": "", "data-wire": get(wire) }).children(Socket(h, "demo"))
      ),
      h.div.class("demo-nodes").children(
        Array.map(nodes, ({ name, wire: own }) =>
          h.button
            .key(own)
            .class("demo-node")
            .attrs({ type: "button", "data-node": own, "aria-pressed": `${get(wire) === own}` })
            .on("click", take(wire, "Pointed")(own))
            .children(h.span.class("demo-socket").attrs({ "data-wire": own, "data-socket": "" }), name)
        )
      ),
      Cable(h, {
        from: "[data-words]",
        to: Option.some(`[data-node="${get(wire)}"] [data-socket]`),
        wire: get(wire)
      })
    ),
  isWide: true,
  isOnCanvas: true,
  props: {
    from: "Finds where it begins, in the element that the cable is in.",
    to: "Finds where it ends. Without an end there is no cable.",
    wire: "The type of what runs through it, which has a color."
  }
})
