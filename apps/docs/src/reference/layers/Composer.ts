/**
 * Puts layers together: what a program needs and what it runs on, in a
 * sentence, and under it the layers for that, as a drawing whose boxes can be
 * other layers, and as code.
 */
import { Array, Effect, Option, Schema, Stream, String } from "effect"
import { Scene } from "effect-diagram"
import { Subscription, UiSchema, type View } from "effect/ui"
import { Html } from "effect/ui/html"
import { Moving, slides } from "../../diagram/Moving.ts"
import { Choice } from "../../ui/Choice.ts"
import { Pick, type PickOption } from "../../ui/Pick.ts"
import { Sample } from "../../ui/Sample.ts"
import { Channels, Drawings, LayersData, Platform, type Provided, type Sentence } from "../Data.ts"
import { Fact, Facts } from "../Facts.ts"
import { codeOf } from "./code.ts"
import { keyOf, needed, type Plan, planOf, type Question, replaced } from "./plan.ts"

/** The question as it is in the address: by name, with commas between them. */
export const Asked = Schema.Struct({
  for: Schema.optional(Schema.String),
  on: Schema.optional(Schema.String),
  with: Schema.optional(Schema.String)
})
export type Asked = typeof Asked.Type

const Message = UiSchema.TaggedEnum({
  Drew: { key: Schema.String, drawings: Drawings },
  /** The service at this place in the sentence. */
  PickedNeed: { at: Schema.Int, name: Schema.String },
  PickedPlatform: { on: Schema.String },
  PickedLayer: { name: Schema.String, by: Schema.String }
})

const usual = "ComfyClient"
const isPlatform = Schema.is(Platform)
const namesIn = (text = ""): ReadonlyArray<string> =>
  Array.filter(
    Array.map(String.split(text, ","), (each) => String.trim(each)),
    (name) => name !== ""
  )

const questionOf = ({ services }: LayersData, asked: Asked): Question => {
  const { for: names, on, with: chosen } = asked
  const needs = Array.flatMap(namesIn(names), (name) =>
    Array.flatMap(services, ({ isOwn, name: title, to }) =>
      isOwn && (title === name || String.endsWith(to, `#${name}`)) ? [to] : []
    )
  )
  return {
    needs:
      needs.length > 0 ? Array.dedupe(needs) : Array.flatMap(services, ({ name, to }) => (name === usual ? [to] : [])),
    on: isPlatform(on) ? on : "node",
    chosen: namesIn(chosen)
  }
}

const platforms: ReadonlyArray<{ readonly value: Platform; readonly label: string }> = [
  { value: "node", label: "on Node" },
  { value: "bun", label: "on Bun" },
  { value: "browser", label: "in a browser" }
]

const plainly = (sentence: Sentence) =>
  Array.join(
    Array.map(sentence, ({ text }) => text),
    ""
  )

const optionOf = ({ from, name, says }: Pick<Provided, "from" | "name" | "says">): PickOption => ({
  value: name,
  label: name,
  note: from,
  says: plainly(says)
})

const nameIn = ({ services }: LayersData, to: string): Option.Option<string> =>
  Option.map(
    Array.findFirst(services, (service) => service.to === to),
    ({ name }) => name
  )

/** On a phone the names have no boxes, so there is room for a finger and for the sign that they can be changed. */
const room = { wide: { x: 0, y: 0, width: 0, height: 0 }, narrow: { x: -8, y: -9, width: 34, height: 18 } } as const

const placeOf = (scene: Scene.Scene, name: string, around: (typeof room)[keyof Drawings]) =>
  Option.map(
    Array.findFirst(Scene.parts(scene), ({ part, role }) => part === `nodes/${name}` && role === "node"),
    ({ box }) => ({
      left: `${((box.x + around.x) / scene.width) * 100}%`,
      top: `${((box.y + around.y) / scene.height) * 100}%`,
      width: `${((box.width + around.width) / scene.width) * 100}%`,
      height: `${((box.height + around.height) / scene.height) * 100}%`
    })
  )

const draw = (plan: Plan, nameOf: (service: string) => string) =>
  Effect.flatMap(
    Effect.promise(() => import("./inPage.ts")),
    ({ drawInPage }) => drawInPage(plan, nameOf)
  )

export const Composer = Html.component({
  name: "Composer",
  props: Schema.Struct({ data: LayersData, asked: Asked }),
  model: Schema.Struct({
    /** The last that was drawn here. The build drew the first one. */
    drawn: Schema.optional(Schema.Struct({ key: Schema.String, drawings: Drawings }))
  }),
  message: Message,
  events: UiSchema.TaggedEnum({ Asked: { asked: Asked } })
}).make({
  init: () => ({}),
  update: ($, message) => {
    const { asked, data } = $.props
    const question = questionOf(data, asked)
    const ask = (next: Question) => {
      const { chosen, needs, on } = needed(data, next)
      const names = Array.getSomes(Array.map(needs, (to) => nameIn(data, to)))
      const isUsual = names.length === 1 && names[0] === usual
      return $.set($.model).emit({
        _tag: "Asked",
        asked: {
          for: isUsual ? undefined : Array.join(names, ","),
          on: on === "node" ? undefined : on,
          with: chosen.length === 0 ? undefined : Array.join(chosen, ",")
        }
      })
    }
    return Message.match(message, {
      Drew: ({ drawings, key }) => $.evolve({ drawn: { key, drawings } }),
      PickedNeed: ({ at, name }) => {
        const service = Array.findFirst(data.services, (each) => each.name === name)
        return ask({
          ...question,
          needs: [
            ...question.needs.slice(0, at),
            ...Array.map(Option.toArray(service), ({ to }) => to),
            ...question.needs.slice(at + 1)
          ]
        })
      },
      PickedPlatform: ({ on }) => ask({ ...question, on: isPlatform(on) ? on : question.on }),
      PickedLayer: ({ by, name }) => ask(replaced(data, question, { name, by }))
    })
  },
  subscriptions: ({ model, props: { asked, data } }) => {
    const plan = planOf(data, questionOf(data, asked))
    const key = keyOf(plan)
    const isThere = key === model.drawn?.key || key === keyOf(planOf(data, questionOf(data, {})))
    const nameOf = (to: string) => Option.getOrElse(nameIn(data, to), () => to)
    return [
      !isThere &&
        Subscription.make("draw", key, () =>
          Stream.fromEffect(
            Effect.map(
              draw(plan, (to) => nameOf(to)),
              (drawings) => Message.Drew({ key, drawings })
            )
          )
        )
    ]
  },
  view: (h, { drawn }) => {
    const { asked, data } = h.props
    const question = questionOf(data, asked)
    const plan = planOf(data, question)
    const own = Array.filter(data.services, ({ isOwn }) => isOwn)
    const first = keyOf(planOf(data, questionOf(data, {})))
    const shown = drawn === undefined || keyOf(plan) === first ? { key: first, drawings: data.drawings } : drawn

    const Need = (at: number, service: string | undefined) => {
      const others = Array.filter(own, ({ to }) => to === service || !Array.contains(question.needs, to))
      const none =
        service === undefined
          ? [{ value: "", label: "nothing else" }]
          : question.needs.length > 1
            ? [{ value: "", label: "leave it out" }]
            : []
      return Pick(h, {
        key: `need-${at}`,
        props: {
          name: service === undefined ? "Something else that your program needs" : "What your program needs",
          value: Option.getOrElse(
            Option.flatMap(Option.fromUndefinedOr(service), (to) => nameIn(data, to)),
            () => ""
          ),
          options: [...none, ...Array.map(others, (each) => optionOf(each))]
        },
        onEmit: { Picked: ({ value }) => Message.PickedNeed({ at, name: value }) }
      })
    }
    /** A choice with the sign after it, which would begin a line without it. */
    const With = (key: string, choice: View.Content<typeof Message.Type>, sign: string) =>
      h.span.key(`${key}-with`).class("asked-part").children(choice, sign)
    const more = question.needs.length
    // No `h.p`: a browser ends a paragraph where a `div` begins, and what opens under a choice is one.
    const Sentence = h.div.class("asked").children(
      "My program needs ",
      ...Array.flatMap(question.needs, (service, at) => [
        With(`need-${at}`, Need(at, service), at === more - 1 ? "" : ","),
        " "
      ]),
      "and ",
      With("more", Need(more, undefined), ","),
      " and runs ",
      With(
        "on",
        Choice(h, {
          key: "on",
          props: { name: "What it runs on", value: question.on, look: "word", options: platforms },
          onEmit: { Picked: ({ value }) => Message.PickedPlatform({ on: value }) }
        }),
        "."
      )
    )

    const Drawing = (form: keyof Drawings) => {
      const scene = shown.drawings[form]
      const Card = ({ choices, giver: { name }, service }: Plan["steps"][number]) =>
        Option.map(placeOf(scene, name, room[form]), (place) =>
          h.div
            .key(name)
            .class("layer-card")
            .style(place)
            .children(
              Pick(h, {
                key: `${form}-${name}`,
                props: {
                  look: "cover",
                  name: `${name}, which gives ${Option.getOrElse(nameIn(data, service), () => "it")}`,
                  value: name,
                  options: Array.flatMap(choices, (choice) =>
                    Array.map(
                      Array.filter(data.givers, (giver) => giver.name === choice),
                      (giver) => optionOf(giver)
                    )
                  )
                },
                onEmit: { Picked: ({ value }) => Message.PickedLayer({ name, by: value }) }
              })
            )
        )
      return h.div
        .key(form)
        .class("layers-drawing", `is-${form}`)
        .style({ "--width": `${scene.width}px` })
        .children(
          Moving(h, {
            key: `drawing-${form}`,
            props: { scene, version: shown.key, between: slides, label: "The layers, from your program down" }
          }),
          ...Array.getSomes(
            Array.map(
              Array.filter(plan.steps, ({ choices }) => choices.length > 1),
              (step) => Card(step)
            )
          )
        )
    }

    const fails = Array.dedupe(Array.flatMap(plan.steps, ({ giver }) => giver.fails))
    const open = Array.dedupe(Array.map(plan.open, ({ service }) => service))
    return h.div.class("layers-composer").children(
      Sentence,
      h.div.class("composed").children(
        h.div.class("composed-drawing").children(Drawing("wide"), Drawing("narrow")),
        h.div.class("composed-code").children(
          Sample(h, { key: "code", props: { code: codeOf(plan, question.on) } }),
          h.dl.class("facts").children(
            Facts(h, {
              channels: Channels.cases.Layer.make({
                gives: { names: question.needs, open: false },
                fails: { names: fails, open: false },
                needs: { names: open, open: false }
              }),
              names: data.names
            }),
            open.length > 0 &&
              Fact(h, "Missing", "No layer here gives that where your program runs, so it needs one of yours.")
          )
        )
      )
    )
  }
})
