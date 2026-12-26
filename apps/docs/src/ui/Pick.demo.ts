import type { Component } from "effect/ui"
import { Array, Record, String } from "effect"
import { code, demo } from "../design/demo.ts"
import { oneOf } from "../design/knobs.ts"
import { Pick } from "./Pick.ts"

const samplers = {
  euler: "The plainest one, and a good one to begin with.",
  euler_ancestral: "Adds noise at each step, so more steps go on changing the picture.",
  heun: "Looks twice at each step, and takes twice as long.",
  dpm_2: "Of the second order, as slow as `heun`.",
  dpmpp_2m: "Sharp after 20 to 30 steps, at the speed of `euler`.",
  dpmpp_2m_sde: "The same with noise at each step, for finer texture.",
  dpmpp_3m_sde: "Of the third order. It needs 30 steps or more.",
  ddim: "Straight from noise to picture, the same way each time.",
  uni_pc: "Good with 10 steps or fewer.",
  lcm: "For models that were made faster, with 4 to 8 steps.",
  res_multistep: "What the newest video models are run with."
}
const value = oneOf("value", ["dpmpp_2m", "euler", "uni_pc", "lcm"])

export const PickDemo = demo<Component.Props<typeof Pick>>({
  name: "Pick",
  says: "One of many, found by a part of its name. Each can say what it is. With a dozen or fewer, a `Choice` is quicker.",
  code: code`Pick(h, {
  key: "sampler",
  props: {
    name: "Sampler",
    value: ${value},
    options: samplers
  },
  onEmit: {
    Picked: ({ value }) => Message.SetSampler({ value })
  }
})`,
  view: (h, { get, key, take }) =>
    h.div(
      "It draws with ",
      Pick(h, {
        key,
        props: {
          name: "Sampler",
          value: get(value),
          options: Array.map(Record.toEntries(samplers), ([name, says]) => ({
            value: name,
            label: name,
            says: String.replaceAll(says, "`", "")
          }))
        },
        onEmit: { Picked: ({ value: picked }) => take(value, "SetSampler")(picked) }
      }),
      "."
    ),
  states: [
    { name: "Hover", under: "hover", at: ".choice-trigger" },
    { name: "Focus", under: "focus", at: ".choice-trigger" }
  ],
  room: 16,
  props: {
    name: "What is chosen, for those who hear the page.",
    value: "The one that is chosen.",
    shown: "How the chosen one is written, where that isn't its label, such as what to pick while none is.",
    options: "As those of a `Choice`. Each can also say what it is, in a sentence.",
    look: "A `word` in a sentence, a `button` in a bar, the `field` of a form, or the `cover` of all it lies on, such as a box of a drawing."
  },
  keys: [
    [["\u{2193}", "\u{2191}"], "go through the ones that match"],
    [["Enter"], "picks the one that is marked"],
    [["Esc"], "closes it and changes nothing"]
  ]
})
