/** A component of the kit in one of its states, to look at only. */
import { Array, Option, Record, Schema } from "effect"
import { Html } from "effect/ui/html"
import { DemoMessage, type Live } from "./demo.ts"
import { read } from "./knobs.ts"
import { demos } from "./registry.ts"
import { PutUnder } from "./under.ts"

export const Picture = Html.component({
  name: "Picture",
  props: Schema.Struct({
    /** Which demo, and which of its states. */
    demo: Schema.String,
    state: Schema.Int
  }),
  model: Schema.Null,
  message: DemoMessage
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    Option.match(
      Option.flatMap(Record.get(demos, h.props.demo), (demo) =>
        Option.map(Array.get(demo.states ?? [], h.props.state), (state) => ({ demo, state }))
      ),
      {
        onNone: () => h.div,
        onSome: ({ demo, state: { at, settings = {}, under } }) => {
          const live: Live = {
            // A part can make an id of its key.
            key: `picture-${h.props.state}`,
            get: (knob) => read(settings, knob),
            take: () => () => DemoMessage.ClickedReset(),
            say: () => DemoMessage.ClickedReset()
          }
          const stage = h.div.class("state-stage").attr("inert", "")
          return (
            under === undefined ? stage : stage.onMount(PutUnder({ state: under, ...(at !== undefined && { at }) }))
          ).children(demo.view(h, live))
        }
      }
    )
})
