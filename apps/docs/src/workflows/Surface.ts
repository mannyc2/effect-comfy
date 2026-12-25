/**
 * What is the best way to make this on my GPU? The question is a sentence
 * that you change, the answer comes right after it, and the canvas shows what
 * it was chosen from.
 */
import { Array, Option, Order, Schema } from "effect"
import { Command, Router, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { type Chosen, gpuFor, Machine } from "../app/Machine.ts"
import { MachineChoice } from "../app/MachineChoice.ts"
import { Recipe } from "../data/Collection.ts"
import type { Gpu } from "../data/Gpus.ts"
import { lastOf } from "../data/lastOf.ts"
import { Card } from "../data/Opened.ts"
import { Make, madeOf, nameOf, tasks } from "../data/Tasks.ts"
import { near, short, spoken, waits } from "../data/Time.ts"
import { Glance } from "../open/Glance.ts"
import { DocsRoute, WorkflowsRoute } from "../routes.ts"
import { Aloud } from "../ui/Aloud.ts"
import { ButtonLink } from "../ui/Button.ts"
import { Cable, Socket } from "../ui/Cable.ts"
import { Choice } from "../ui/Choice.ts"
import { SearchField } from "../ui/SearchField.ts"
import { Segments } from "../ui/Segments.ts"
import { Canvas, hrefOf, matches, type Tag } from "./Canvas.ts"
import { answerOf, type By, type Field, fieldOf, frontOf, type Pin, prefer, scaleOf, type Timed } from "./field.ts"
import { Shot } from "./Shot.ts"

const Message = UiSchema.TaggedEnum({
  PickedMake: { make: Schema.String },
  PickedWait: { seconds: Schema.Finite },
  DraggedWait: { at: Schema.Finite },
  DroppedWait: { at: Schema.Finite },
  PickedBy: { by: Schema.String },
  TypedFind: { text: Schema.String },
  Pointed: { id: Schema.String },
  Left: {}
})
type Message = typeof Message.Type

const isMake = Schema.is(Make)

const pointing = { onPoint: (id: string) => Message.Pointed({ id }), onLeave: Message.Left() }

const fieldFor = lastOf((recipes: ReadonlyArray<Recipe>, own: ReadonlyArray<Card>, make: Make, gpu: Gpu, by: By) =>
  fieldOf({ recipes, own, make, gpu, by })
)
/** By time, which the answer is found with whatever the canvas is ordered by. */
const timedFor = lastOf((recipes: ReadonlyArray<Recipe>, own: ReadonlyArray<Card>, make: Make, gpu: Gpu) =>
  fieldOf({ recipes, own, make, gpu, by: "time" })
)
/** The same one for as long as the machine stays the same. */
const gpuNow = lastOf((chosen: Chosen) => gpuFor(chosen))
const scaleFor = lastOf((recipes: ReadonlyArray<Recipe>, make: Make) =>
  scaleOf(make === "anything" ? recipes : Array.filter(recipes, ({ task }) => task === make))
)
const frontFor = lastOf((field: Field) =>
  Array.sortWith(
    Array.filter(field.spots, ({ best }) => best),
    ({ fit }: Timed) => fit.seconds,
    Order.Number
  )
)

const usually = { make: "image", seconds: 20, by: "time" } as const

const wayOf = (by: string): By => (by === "likeness" || by === "date" ? by : "time")

const recipeHref = (id: string): string => DocsRoute.Recipe.href({ params: { id } })

const Answer = <M>(h: Html.H<M>, { fit, recipe }: Timed) =>
  h.div.class("answer").children(
    h.a
      .class("answer-picture")
      .attr("href", recipeHref(recipe.id))
      .children(
        Shot(h, recipe, { sizes: "(max-width: 62rem) 90vw, 27rem", alt: `What ${recipe.title} makes` }),
        Socket(h, "answer").attr("data-wire", "IMAGE")
      ),
    h.div
      .class("answer-words")
      .children(
        h.h2(recipe.title),
        ButtonLink(h, { href: recipeHref(recipe.id) }).children("Open"),
        h.p.children(
          `Done in ${spoken(fit.seconds)}, with ${Math.round(recipe.cost.memory)} GB of memory. `,
          fit.squeezed ? "A part of the model has no room on your card, which slows it down. " : "",
          `Preferred ${Math.round(recipe.cost.preferred * 10)} times in 10.`
        )
      )
  )

const Other = <M>(h: Html.H<M>, { fit, recipe }: Timed, than: Timed) => {
  const apart = Math.abs(fit.seconds - than.fit.seconds)
  const sooner = fit.seconds < than.fit.seconds
  const votes = prefer(recipe, than.recipe)
  return h.li.key(recipe.id).children(
    h.a
      .class("other")
      .attr("href", recipeHref(recipe.id))
      .children(
        Shot(h, recipe, { sizes: "56px" }),
        h.span.children(
          h.strong(recipe.title),
          ` is ${spoken(apart)} ${sooner ? "quicker" : "slower"}. `,
          votes === 5
            ? "People like both as much."
            : votes < 5
              ? `${10 - votes} of 10 people prefer the one above.`
              : `${votes} of 10 people prefer it.`
        )
      )
  )
}

/** The last one that someone opened for this task. */
const Own = <M>(h: Html.H<M>, { card, fit }: Pin, than: Timed) => {
  const apart = Math.abs(fit.seconds - than.fit.seconds)
  return h.li.key(card.id).children(
    h.a
      .class("other")
      .attr("href", hrefOf({ card, fit, recipe: card.recipe }))
      .children(
        Glance(h, card),
        h.span.children(
          "Yours, ",
          h.strong(card.recipe.title),
          fit.fits
            ? `, is ${apart < 0.5 ? "as quick" : `${spoken(apart)} ${fit.seconds < than.fit.seconds ? "quicker" : "slower"}`}.`
            : ", has no room on this card."
        )
      )
  )
}

/** How people like one next to the one that the page recommends. */
const against = (votes: number, title: string): string =>
  votes === 5
    ? `People like it as much as ${title}`
    : votes < 5
      ? `${10 - votes} of 10 people prefer ${title}`
      : `${votes} of 10 people prefer it to ${title}`

/** The best of each task that is done in time. */
const bestOfEach = lastOf((field: Field, seconds: number) =>
  Array.map(tasks, (task) => ({
    task,
    best: answerOf(frontOf(Array.filter(field.spots, ({ fit, recipe }) => fit.fits && recipe.task === task)), seconds)
  }))
)

const Each = <M>(
  h: Html.H<M>,
  field: Field,
  seconds: number,
  { onLeave, onPoint }: { readonly onPoint: (id: string) => M; readonly onLeave: M }
) =>
  h.ul.class("each").children(
    Array.map(bestOfEach(field, seconds), ({ best, task }) =>
      h.li.key(task).children(
        Option.match(best, {
          onNone: () =>
            h.span
              .class("other none")
              .children(
                h.span.class("none-picture"),
                h.span(h.strong(nameOf(task)), h.span.class("each-title").children("Takes longer"))
              ),
          onSome: ({ fit, recipe }) =>
            h.a
              .class("other")
              .attr("href", recipeHref(recipe.id))
              .on("pointerenter", onPoint(recipe.id))
              .on("pointerleave", onLeave)
              .on("focus", onPoint(recipe.id))
              .on("blur", onLeave)
              .children(
                Shot(h, recipe, { sizes: "56px" }),
                h.span(
                  h.strong(nameOf(task)),
                  h.span.class("each-title").children(`${short(fit.seconds)}, ${recipe.title}`)
                )
              )
        })
      )
    )
  )

export const Surface = Html.component({
  name: "Surface",
  props: Schema.Struct({
    route: WorkflowsRoute,
    from: Schema.optional(Schema.String),
    recipes: Schema.Array(Recipe),
    /** What someone opened here. The last one comes first. */
    own: Schema.Array(Card)
  }),
  model: Schema.Struct({
    /** Where the line is while you drag it. The address has it once you let go. */
    dragged: Schema.NullOr(Schema.Finite),
    pointed: Schema.NullOr(Schema.String)
  }),
  message: Message,
  reads: { machine: Machine }
}).make({
  init: () => ({ dragged: null, pointed: null }),
  update: ($, message) => {
    const { recipes, route } = $.props
    const look = (patch: Parameters<typeof Router.patchSearch<typeof DocsRoute, typeof route>>[2]) =>
      $.run(Router.patchSearch(DocsRoute, route, patch).pipe(Command.asNoop))
    const waitAt = (at: number) => near(scaleFor(recipes, route.search.make ?? usually.make).seconds(at))
    return Message.match(message, {
      PickedMake: ({ make }) => (isMake(make) ? look({ make }) : $.model),
      PickedWait: ({ seconds }) => look({ in: seconds }),
      DraggedWait: ({ at }) => $.evolve({ dragged: waitAt(at) }),
      DroppedWait: ({ at }) =>
        $.evolve({ dragged: null }).run(Router.patchSearch(DocsRoute, route, { in: waitAt(at) }).pipe(Command.asNoop)),
      PickedBy: ({ by }) => look({ by: wayOf(by) }),
      TypedFind: ({ text }) => look({ find: text === "" ? undefined : text }),
      Pointed: ({ id }) => $.evolve({ pointed: id }),
      Left: () => $.evolve({ pointed: null })
    })
  },
  view: (h, { dragged, pointed }) => {
    const { own, recipes, route } = h.props
    const { by = usually.by, find = "", make = usually.make } = route.search
    const seconds = dragged ?? route.search.in ?? usually.seconds
    const gpu = gpuNow(h.reads.machine)
    const timed = timedFor(recipes, own, make, gpu)
    const field = by === "time" ? timed : fieldFor(recipes, own, make, gpu, by)
    const front = frontFor(timed)
    const answer = make === "anything" ? Option.none() : answerOf(front, seconds)
    const at = Option.getOrElse(
      Option.flatMap(answer, (found) => Array.findFirstIndex(front, (each) => each.recipe.id === found.recipe.id)),
      () => -1
    )
    const others = Array.getSomes([Array.get(front, at - 1), Array.get(front, at + 1)])
    // The last one of yours, which may not be the first one from the left.
    const latest = Option.flatMap(
      Array.findFirst(own, ({ recipe }) => recipe.task === make),
      ({ id }) => Array.findFirst(timed.pins, ({ card }) => card.id === id)
    )
    const spot = Option.flatMap(Option.fromNullOr(pointed), (id): Option.Option<Tag["spot"]> =>
      Option.orElse(
        Array.findFirst(field.spots, (each) => each.recipe.id === id),
        () =>
          Option.map(
            Array.findFirst(field.pins, ({ card }) => card.id === id),
            (pin) => ({ ...pin, y: 0, size: 0 })
          )
      )
    )
    const noAnswer = Option.match(Array.head(front), {
      onNone: () => `Nothing here fits on ${gpu.called}.`,
      onSome: ({ fit, recipe }) =>
        `Nothing is that quick on ${gpu.called}. ${recipe.title} takes ${spoken(fit.seconds)}.`
    })
    const isNoneFound =
      find !== "" && !Array.some([...field.spots, ...field.out], ({ recipe }) => matches(recipe, find))
    const waitOptions = Array.contains(waits, seconds) ? waits : Array.sort([...waits, seconds], Order.Number)
    return h.div.class("surface").children(
      h.section.class("ask").children(
        h.h1.class("sentence").children(
          "Make ",
          Choice(h, {
            key: "make",
            props: {
              name: "What to make",
              look: "word",
              value: make,
              shown: madeOf(make),
              options: [
                ...Array.map(tasks, (task) => ({ value: task, label: nameOf(task) })),
                { value: "anything", label: "Anything" }
              ]
            },
            onEmit: { Picked: ({ value }) => Message.PickedMake({ make: value }) }
          }),
          " on ",
          MachineChoice(h, { key: "machine", props: { look: "word" } }),
          " in ",
          Choice(h, {
            key: "wait",
            props: {
              name: "The longest you want to wait",
              look: "word",
              value: `${seconds}`,
              shown: spoken(seconds),
              options: Array.map(waitOptions, (each) => ({ value: `${each}`, label: spoken(each) }))
            },
            onEmit: { Picked: ({ value }) => Message.PickedWait({ seconds: Number(value) }) }
          })
        ),
        make === "anything"
          ? Each(h, timed, seconds, pointing)
          : Option.match(answer, {
              onNone: () => h.p.class("no-answer").children(noAnswer),
              onSome: (found) => [
                Answer(h, found),
                h.ul.class("others").children(
                  Array.map(others, (each) => Other(h, each, found)),
                  Option.getOrUndefined(Option.map(latest, (pin) => Own(h, pin, found)))
                )
              ]
            }),
        Aloud(
          h,
          make === "anything"
            ? undefined
            : Option.match(answer, {
                onNone: () => noAnswer,
                onSome: ({ fit, recipe }) => `${recipe.title}, done in ${spoken(fit.seconds)}`
              })
        ),
        h.p.class("honest").children("These times, memory and votes are made up. Nobody has measured them yet.")
      ),
      h.section
        .class("field canvas-scope")
        .attrs({ "aria-label": "All recipes", "data-by": by })
        .children(
          h.div.class("field-bar").children(
            SearchField(h, {
              name: "Find a model or a part",
              placeholder: "Find a model",
              value: find,
              onType: (text) => Message.TypedFind({ text })
            }),
            Segments(h, {
              name: "Order by",
              value: by,
              items: [
                { value: "time", label: "Time" },
                { value: "likeness", label: "Likeness" },
                { value: "date", label: "Date" }
              ],
              onPick: (value) => Message.PickedBy({ by: value })
            })
          ),
          h.p
            .class("none-found")
            .attr("role", "status")
            .children(isNoneFound && `Nothing here has “${find}” in its name, its model or its parts.`),
          Canvas(h, {
            field,
            by,
            find,
            until: { at: Math.min(1, Math.max(0, scaleFor(recipes, make).place(seconds))), seconds },
            onDrag: (place) => Message.DraggedWait({ at: place }),
            onDrop: (place) => Message.DroppedWait({ at: place }),
            pointing,
            answer: Option.map(answer, ({ recipe }) => recipe.id),
            from: h.props.from,
            memory: gpu.memory,
            pointed: Option.map(spot, (found) => ({
              spot: found,
              note:
                found.card === undefined
                  ? Option.match(answer, {
                      onNone: () => "",
                      onSome: (best) =>
                        best.recipe.id === found.recipe.id || make === "anything"
                          ? ""
                          : against(prefer(found.recipe, best.recipe), best.recipe.title)
                    })
                  : "Yours, so nobody has voted on it"
            }))
          })
        ),
      Cable(h, {
        from: '[data-cable="answer"]',
        to: Option.map(answer, ({ recipe }) => `[data-recipe="${recipe.id}"]`),
        wire: "IMAGE"
      })
    )
  }
})
