/** The web page of a program, for someone to use it before they read any code. */
import { Array, Option, Schema } from "effect"
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Aloud } from "../ui/Aloud.ts"
import { Output, Page, Seen } from "./Output.ts"
import { PressInPage, RunProgram } from "./Programs.ts"
import { sayingOf } from "./saying.ts"
import { WebPage } from "./WebPage.ts"

const Message = UiSchema.TaggedEnum({
  Typed: { words: Schema.String },
  Pressed: { button: Schema.String },
  Heard: { output: Output },
  /** The page has no code to run it with. */
  Failed: { problem: Schema.String }
})

/** Until it answers, a press on any of its buttons would be lost. */
const withoutButtons = (page: ReadonlyArray<Seen>): ReadonlyArray<Seen> =>
  Array.map(page, (part) =>
    Seen.guards.Button(part) ? Seen.cases.Button.make({ text: part.text, isOff: true }) : part
  )

export const LivePage = Html.component({
  name: "LivePage",
  props: Page,
  model: Schema.Struct({
    words: Schema.NullOr(Schema.String),
    /** The run that someone started. */
    run: Schema.NullOr(Schema.Struct({ outputs: Schema.Array(Output), isRunning: Schema.Boolean })),
    problem: Schema.NullOr(Schema.String)
  }),
  message: Message,
  // The run ends when someone leaves the page or loads it again.
  restore: (model) => (model.run?.isRunning === true ? { ...model, run: null } : model)
}).make({
  init: () => ({ words: null, run: null, problem: null }),
  update: {
    Typed: ($, { words }) => $.evolve({ words }),
    Pressed: ($, { button }) => {
      const { id } = $.props
      if ($.model.run?.isRunning === true) {
        return $.run(PressInPage.make({ id, button }).pipe(Command.asNoop))
      }
      const visit = { words: $.model.words ?? $.props.words, pressed: button }
      return $.evolve({ run: { outputs: [], isRunning: true }, problem: null }).run(
        RunProgram.make({ id, values: {}, visit }).pipe(
          Command.match({
            onSuccess: (output) => Message.Heard({ output }),
            onFailure: ({ message: problem }) => Message.Failed({ problem })
          })
        )
      )
    },
    Heard: ($, { output }) =>
      $.model.run === null
        ? $.model
        : $.evolve({
            run: { outputs: [...$.model.run.outputs, output], isRunning: !Output.guards.Ended(output) }
          }),
    Failed: ($, { problem }) => $.evolve({ run: null, problem })
  },
  view: (h, { problem, run, words }) => {
    const { address, after, before, words: first } = h.props
    const seen = Option.map(
      Array.findLast(run?.outputs ?? [], (each) => Output.guards.Shown(each)),
      ({ page }) => page
    )
    const isRunning = run?.isRunning === true
    return h.figure.class("result").children(
      WebPage(h, {
        address,
        page: Option.getOrElse(seen, () => (run === null ? after : withoutButtons(before))),
        isLoading: isRunning && Option.isNone(seen),
        on: {
          words: isRunning && Option.isSome(seen) ? undefined : (words ?? first),
          isAtWork: isRunning,
          onType: (typed) => Message.Typed({ words: typed }),
          onPress: (button) => Message.Pressed({ button })
        }
      }),
      problem !== null && h.p.class("result-problem").children(problem),
      Aloud(h, problem ?? (run === null ? undefined : sayingOf(run.outputs)))
    )
  }
})
