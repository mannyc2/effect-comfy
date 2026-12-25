/**
 * A program and ComfyUI, with a cable between them that anyone can pull while
 * a picture is made. Under them is the record of what went over it, as the
 * network noted it. Until someone runs it, it shows the run of the site's build.
 */
import { Array, Option, Schema } from "effect"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { grows, Moving } from "../../diagram/Moving.ts"
import { Button } from "../../ui/Button.ts"
import { Develop } from "../../viewer/Develop.ts"
import { forms } from "./forms.ts"
import { picture } from "./picture.ts"
import { Drawings, Record } from "./Record.ts"
import { Rope } from "./Rope.ts"
import { lineLayer, MoveCable, RunLine } from "./RunLine.ts"
import { Seen } from "./Seen.ts"
import { type Story, storyOf } from "./story.ts"

const Message = UiSchema.TaggedEnum({
  ClickedRun: {},
  Saw: { seen: Seen, drawings: Schema.optional(Drawings) },
  Failed: { problem: Schema.String },
  ClickedCable: {},
  MovedPlug: { isIn: Schema.Boolean }
})

/** A picture as far as someone knows it: noise at first, and in the end the picture itself. */
const Screen = <M>(h: Html.H<M>, { isWhole, share }: { readonly isWhole: boolean; readonly share: number }) =>
  h.div
    .class("lost-screen")
    .children(
      isWhole
        ? h.img.key("whole").attrs({ src: picture, alt: "", width: "512", height: "512", loading: "lazy" })
        : h.div.key("half").children(Develop(h, { href: picture, share }))
    )

const shareOf = (step: number, of: number): number => (of === 0 ? 0 : step / of)

const programSays = (story: Story, isIn: boolean, isRunning: boolean): string =>
  Option.isSome(story.picture)
    ? "Has the picture"
    : !isRunning
      ? "Gave up"
      : story.heard === 0
        ? isIn
          ? "Asks for a picture"
          : "Gets no answer"
        : isIn && story.isBack
          ? `Step ${story.heard} of ${story.of}`
          : `No word since step ${story.heard}`

const comfySays = ({ isDone, of, reached, taken }: Story): string =>
  isDone
    ? taken === 1
      ? "Done. It ran once."
      : `Done. It ran ${taken} times.`
    : taken === 0
      ? "Has nothing to do"
      : reached === 0
        ? "Loads the model"
        : `Step ${reached} of ${of}`

export const LineNoDeps = Html.component({
  name: "Line",
  props: Record,
  model: Schema.Struct({
    seen: Schema.Array(Seen),
    drawings: Drawings,
    /** How often the record was drawn. */
    version: Schema.Int,
    isIn: Schema.Boolean,
    /** Why the last run ended without the picture. */
    problem: Schema.NullOr(Schema.String)
  }),
  message: Message
}).make({
  init: ({ props }) => ({ seen: props.seen, drawings: props.drawings, version: 0, isIn: true, problem: null }),
  update: ($, message) =>
    Message.match(message, {
      ClickedRun: () =>
        $.evolve({ problem: null }).run(
          RunLine.make().pipe(
            Command.match({
              onSuccess: (step) => Message.Saw(step),
              onFailure: ({ message: problem }) => Message.Failed({ problem })
            })
          )
        ),
      Saw: ({ drawings, seen }) =>
        $.evolve({
          // Until the next run begins, what there is to see is of the last one.
          seen: Seen.guards.Began(seen) ? [seen] : Array.append($.model.seen, seen),
          ...(drawings !== undefined && { drawings, version: (version: number) => version + 1 })
        }),
      Failed: ({ problem }) => $.evolve({ problem }),
      ClickedCable: () => {
        const isIn = !$.model.isIn
        return $.evolve({ isIn }).run(MoveCable.make({ isIn }).pipe(Command.asNoop))
      },
      MovedPlug: ({ isIn }) => $.evolve({ isIn }).run(MoveCable.make({ isIn }).pipe(Command.asNoop))
    }),
  view: (h, { drawings, isIn, problem, seen, version }) => {
    const story = storyOf(seen)
    const isRunning = h.isRunning(RunLine)
    const isOver = !isRunning && Option.isSome(story.picture)
    const Sides = (form: keyof typeof forms) =>
      h.div
        .class(`lost-record is-${form}`)
        .key(form)
        .style({ "--rows": `${h.props.drawings[form].height / forms[form].width}` })
        .children(
          Moving(h, {
            key: form,
            props: {
              scene: drawings[form],
              version,
              between: grows,
              label: "What your program and ComfyUI said to each other"
            }
          })
        )
    return h.div.class("lost").children(
      h.div.class("lost-does").children(
        Button(h, { look: isRunning ? "outline" : "solid", onPress: Message.ClickedRun() }).children(
          isRunning ? "Start over" : "Run it"
        ),
        Button(h, { look: isRunning ? "solid" : "outline", onPress: Message.ClickedCable() }).children(
          isIn ? "Pull the cable" : "Plug it back in"
        ),
        h.p
          .class("lost-outcome")
          .attr("role", "status")
          .children(problem ?? (isOver && version > 0 && outcome(story)))
      ),
      h.div
        .class("lost-stage")
        .attr("data-stage", "")
        .children(
          h.div
            .class("lost-device", isRunning && !isIn && "is-cut")
            .children(
              h.p
                .class("lost-says")
                .children(h.strong("Your program"), h.span.children(programSays(story, isIn, isRunning))),
              Screen(h, { isWhole: Option.isSome(story.picture), share: shareOf(story.heard, story.of) }),
              h.span.class("lost-port").attr("data-port", "near")
            ),
          h.div
            .class("lost-device canvas-scope")
            .children(
              h.p.class("lost-says").children(h.strong("ComfyUI"), h.span.children(comfySays(story))),
              Screen(h, { isWhole: story.isDone, share: shareOf(story.reached, story.of) }),
              h.span.class("lost-port").attr("data-port", "far")
            ),
          Rope(h, { isIn, ...story.traffic, onMoved: (isPlugged) => Message.MovedPlug({ isIn: isPlugged }) })
        ),
      Sides("wide"),
      Sides("narrow"),
      h.p
        .class("honest")
        .children(
          "ComfyUI and the cable are pretend ones. The program is the real library, set to connect again every half second. By default it waits longer each time, up to about 5 seconds."
        )
    )
  }
})

/** What came of it, in the words of someone who watched. */
const outcome = ({ pulls, taken }: Story): string =>
  pulls === 0
    ? "Now pull the cable while it runs."
    : taken === 1
      ? "ComfyUI ran the prompt once, and your program has its picture."
      : `ComfyUI ran the prompt ${taken} times.`

export const Line = LineNoDeps.pipe(Component.provide(lineLayer))
