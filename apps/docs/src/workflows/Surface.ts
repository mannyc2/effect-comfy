/**
 * What is the best way to make this on my GPU? The question is a sentence
 * that you change, the answer comes right after it, and the canvas shows what
 * it was chosen from.
 */
import { Array, Option, Order, Schema, String } from "effect"
import { Command, Component, Router, UiSchema } from "effect/ui"
import { Html, HtmlCommand } from "effect/ui/html"
import { type Chosen, gpuFor, Machine } from "../app/Machine.ts"
import { MachineChoice } from "../app/MachineChoice.ts"
import { Recipe } from "../data/Collection.ts"
import { type Gpu, reference } from "../data/Gpus.ts"
import { lastOf } from "../data/lastOf.ts"
import { Card } from "../data/Opened.ts"
import { Make, madeOf, nameOf, tasks } from "../data/Tasks.ts"
import { lasting, lastingShort, near, spoken, waits } from "../data/Time.ts"
import { Glance } from "../open/Glance.ts"
import { saysAll } from "../peek/Following.ts"
import { DocsRoute, WorkflowsRoute } from "../routes.ts"
import { Aloud } from "../ui/Aloud.ts"
import { Button, ButtonLink } from "../ui/Button.ts"
import { Cable, Socket } from "../ui/Cable.ts"
import { Choice } from "../ui/Choice.ts"
import { Icon } from "../ui/Icon.ts"
import { SearchField } from "../ui/SearchField.ts"
import { Segments } from "../ui/Segments.ts"
import { Canvas, hrefOf, matches, type Pointed } from "./Canvas.ts"
import { answerOf, type By, type Field, fieldOf, frontOf, type Pin, scaleOf, type Timed } from "./field.ts"
import { Shot } from "./Shot.ts"

const Message = UiSchema.TaggedEnum({
  PickedMake: { make: Schema.String },
  /** Someone wants to see what a search has found among those that make something else. */
  AskedForAll: {},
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

const AllRef = Html.ref("AllRecipes", "section")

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

const about = (fit: Timed["fit"]): string =>
  fit.isMeasured || fit.isCut || fit.seconds < 0.95 ? lasting(fit) : `about ${lasting(fit)}`

const Answer = <M>(h: Html.H<M>, { fit, recipe }: Timed) =>
  h.div.class("answer").children(
    h.a
      .class("answer-picture")
      .attrs({ href: recipeHref(recipe.id), ...saysAll })
      .children(
        Shot(h, recipe, { sizes: "(max-width: 62rem) 90vw, 27rem", alt: `What ${recipe.title} makes` }),
        Socket(h, "answer").attr("data-wire", "IMAGE")
      ),
    h.div
      .class("answer-words")
      .children(
        h.h2(recipe.title),
        h.p.children(
          `Takes ${about(fit)} and ${Math.round(recipe.cost.memory)} GB of memory.`,
          fit.squeezed && " A part of the model has no room on your card, which slows it down."
        ),
        ButtonLink(h, { href: recipeHref(recipe.id) }).children("Open workflow", Icon(h, "go"))
      )
  )

/** Which of the numbers are real. */
const measuredIn = lastOf((recipes: ReadonlyArray<Recipe>) => {
  const count = Array.countBy(recipes, ({ cost }) => cost.measured !== undefined)
  return `We measured ${count} of these ${recipes.length} workflows on an ${reference.name}, and a few of them on other cards. All other times and memory are estimates.`
})

/** How long one takes next to the one above it. */
const apartOf = (fit: Timed["fit"], than: Timed): string => {
  const apart = Math.abs(fit.seconds - than.fit.seconds)
  return apart < 0.5
    ? "As quick"
    : `${String.capitalize(lasting({ seconds: apart, isCut: fit.isCut }))} ${fit.seconds < than.fit.seconds ? "quicker" : "slower"}`
}

/** What the ones below it are next to it. */
export const othersName = (
  others: ReadonlyArray<Pick<Timed["fit"], "seconds">>,
  than: Pick<Timed["fit"], "seconds">
): string => {
  const [quicker, slower] = [
    Array.some(others, ({ seconds }) => seconds < than.seconds),
    Array.some(others, ({ seconds }) => seconds > than.seconds)
  ]
  return quicker && slower
    ? "Quicker and slower options"
    : quicker
      ? "Quicker options"
      : slower
        ? "Slower options"
        : "Other options"
}

const Other = <M>(h: Html.H<M>, { fit, recipe }: Timed, than: Timed) =>
  h.li.key(recipe.id).children(
    h.a
      .class("other")
      .attr("href", recipeHref(recipe.id))
      .children(Shot(h, recipe, { sizes: "56px" }), h.span.children(h.strong(recipe.title), apartOf(fit, than)))
  )

/** The last one that someone opened for this task. */
const Own = <M>(h: Html.H<M>, { card, fit }: Pin, than: Timed) =>
  h.li.key(card.id).children(
    h.a
      .class("other")
      .attr("href", hrefOf({ card, fit, recipe: card.recipe }))
      .children(
        Glance(h, card),
        h.span.children(
          h.strong(`${card.recipe.title}, yours`),
          fit.fits ? apartOf(fit, than) : "Has no room on this card"
        )
      )
  )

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
                  h.span.class("each-title").children(`${lastingShort(fit)}, ${recipe.title}`)
                )
              )
        })
      )
    )
  )

/** Of a search that finds nothing on the canvas, and `elsewhere` so many workflows that make something else. */
const NoneFound = (h: Html.H<Message>, find: string, make: Make, elsewhere: number) =>
  elsewhere === 0
    ? [`Nothing here has “${find}” in its name, its model or its parts.`]
    : [
        `Nothing that makes ${madeOf(make)} has “${find}”. `,
        Button(h, { look: "word", onPress: Message.AskedForAll() }).children(
          elsewhere === 1 ? "Show the one that does" : `Show the ${elsewhere} that do`
        )
      ]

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
      // What was pressed is gone then.
      AskedForAll: () =>
        look({ make: "anything" }).run(HtmlCommand.focus(AllRef, () => Component.noop, { preventScroll: true })),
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
    const spot = Option.flatMap(Option.fromNullOr(pointed), (id): Option.Option<Pointed> =>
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
      onSome: ({ fit, recipe }) => `Nothing is that quick on ${gpu.called}. ${recipe.title} takes ${lasting(fit)}.`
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
                (others.length > 0 || Option.isSome(latest)) &&
                  h.h2
                    .class("others-name")
                    .attr("id", "others")
                    .children(
                      othersName(
                        Array.map([...others, ...Option.toArray(latest)], ({ fit }) => fit),
                        found.fit
                      )
                    ),
                h.ul
                  .class("others")
                  .attr("aria-labelledby", "others")
                  .children(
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
                onSome: ({ fit, recipe }) => `${recipe.title}, done in ${lasting(fit)}`
              })
        ),
        h.p.class("honest").children(measuredIn(recipes))
      ),
      h.section
        .ref(AllRef)
        .class("field canvas-scope")
        .attrs({ "aria-label": "All recipes", "data-by": by, tabindex: "-1" })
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
            .children(
              ...(isNoneFound
                ? NoneFound(h, find, make, Array.filter(recipes, (recipe) => matches(recipe, find)).length)
                : [])
            ),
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
            pointed: spot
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
