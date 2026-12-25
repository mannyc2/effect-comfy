/** The runs of a workflow, the newest first: the picture of each, and what was changed for it. */
import { Array, Clock, Option, Predicate, Schema, Stream, String } from "effect"
import { RunRecord } from "effect-comfy/records"
import { AsyncResult } from "effect/reactivity"
import { Component, Subscription, UiSchema } from "effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html"
import { DocumentId, type RunSummary } from "../../src/app/contract/AppSchema.ts"
import { filePath } from "../../src/app/contract/paths.ts"
import { messageOf } from "../logic/AppClient.ts"
import { duration, inFewWords, runName, statusText, when } from "../logic/format.ts"
import { Runs } from "../logic/queries.ts"

export const RunListEvents = UiSchema.TaggedEnum({
  Selected: { id: RunRecord.RunId },
  MarkedBest: { id: Schema.NullOr(RunRecord.RunId) }
})

const Message = UiSchema.TaggedEnum({
  Ticked: { now: Schema.Finite },
  Clicked: { id: RunRecord.RunId },
  Moved: { by: Schema.Int },
  PressedBest: { id: Schema.NullOr(RunRecord.RunId) },
  PressedOlder: {}
})

const page = 60

const Row = Html.ref("Row", "li")

// Only to tell the runs of today from those of yesterday.
const clock = Subscription.make(
  "clock",
  Stream.tick("1 minute").pipe(
    Stream.mapEffect(() => Clock.currentTimeMillis),
    Stream.map((now) => Message.Ticked({ now }))
  )
)

// They work everywhere on the page, except in a field.
const arrows = HtmlSubscription.shortcuts([
  { key: "ArrowDown", message: Message.Moved({ by: 1 }), repeat: true },
  { key: "ArrowUp", message: Message.Moved({ by: -1 }), repeat: true }
])

// The last list that came, also while the server does not answer.
const listed = <E>(result: AsyncResult.AsyncResult<ReadonlyArray<RunSummary>, E>): ReadonlyArray<RunSummary> =>
  Option.getOrElse(AsyncResult.value(result), () => [])

const changesOf = (run: RunSummary, runs: ReadonlyArray<RunSummary>): string => {
  if (Array.isReadonlyArrayEmpty(run.changes)) {
    if (run.by === "terminal") {
      return Array.join(run.models, ", ")
    }
    return run.base === undefined ? "The first one" : "Nothing changed"
  }
  const words = Array.map(Array.take(run.changes, 3), (change) => inFewWords(change))
  const more = run.changes.length - words.length
  const base = Option.flatMapNullishOr(
    Array.findFirst(runs, (other) => other.id === run.base),
    (other) => other.number
  )
  // Said only when it is not the run before this one, which is what a reader expects.
  const from = Option.match(base, {
    onNone: () => "",
    onSome: (number) => (number + 1 === run.number ? "" : ` (from run ${number})`)
  })
  return `${Array.join(words, ", ")}${more > 0 ? `, and ${more} more` : ""}${from}`
}

const factsOf = (run: RunSummary, now: number): string =>
  Array.join(
    Array.filter(
      [
        run.status === "succeeded" ? "" : statusText(run.status),
        run.ms === undefined ? "" : duration(run.ms),
        when(run.startedAt, now)
      ],
      (fact) => String.isNonEmpty(fact)
    ),
    " · "
  )

// What stands where a picture would, for a run without one.
const coverText = (run: RunSummary): string => {
  if (run.cover === undefined) {
    return run.status === "succeeded" ? "No picture" : statusText(run.status)
  }
  return run.cover.media === "video" ? "Video" : run.cover.media === "audio" ? "Sound" : "File"
}

export const RunList = Html.component({
  name: "RunList",
  props: Schema.Struct({
    document: Schema.NullOr(DocumentId),
    selected: Schema.NullOr(RunRecord.RunId),
    best: Schema.NullOr(RunRecord.RunId)
  }),
  model: Schema.Struct({ limit: Schema.Int, now: Schema.Finite }),
  message: Message,
  events: RunListEvents,
  queries: {
    runs: {
      query: Runs,
      args: ({ model, props }) => ({ document: props.document ?? undefined, limit: model.limit })
    }
  }
}).make({
  init: () => ({ limit: page, now: 0 }),
  update: {
    Ticked: ($, { now }) => $.evolve({ now }),
    Clicked: ($, { id }) => $.emit(RunListEvents.Selected({ id })),
    Moved: ($, { by }) => {
      const runs = listed($.queries.runs)
      const at = Array.findFirstIndex(runs, (run) => run.id === $.props.selected)
      const next = Array.get(runs, Option.isSome(at) ? at.value + by : 0)
      return Option.isNone(next)
        ? $.model
        : $.run(HtmlCommand.scrollIntoView(Row.at(next.value.id), () => Component.noop, { block: "nearest" })).emit(
            RunListEvents.Selected({ id: next.value.id })
          )
    },
    PressedBest: ($, { id }) => $.emit(RunListEvents.MarkedBest({ id })),
    PressedOlder: ($) => $.evolve({ limit: (limit) => limit + page })
  },
  subscriptions: () => [clock, arrows],
  view: (h, { limit, now }) => {
    const { best, selected } = h.props
    const runs = listed(h.queries.runs)
    const picked = Array.findFirst(runs, (run) => run.id === selected)
    return h.section
      .class("runs")
      .attr("aria-label", "Runs")
      .children(
        Option.match(AsyncResult.error(h.queries.runs), {
          onNone: () => false,
          onSome: (error) =>
            h.p
              .attr("role", "alert")
              .children(
                Predicate.isTagged(error, "StoreFailed")
                  ? `The kept runs cannot be read: ${error.reason}`
                  : messageOf(error)
              )
        }),
        AsyncResult.isSuccess(h.queries.runs) && Array.isReadonlyArrayEmpty(runs) && h.p("No runs yet."),
        Option.match(picked, {
          onNone: () => false,
          onSome: ({ id, status }) =>
            (id === best || status === "succeeded") &&
            h.button
              .attrs({ type: "button", "aria-pressed": `${id === best}` })
              .on("click", Message.PressedBest({ id: id === best ? null : id }))
              .children("Best so far")
        }),
        Array.isReadonlyArrayNonEmpty(runs) &&
          h.ul
            .class("run-list")
            .attrs({
              role: "listbox",
              tabindex: "0",
              "aria-label": "Runs, the newest first",
              "aria-activedescendant": Option.isSome(picked) ? h.id("run", picked.value.id) : undefined
            })
            .children(
              Array.map(runs, (run) =>
                h.li
                  .key(run.id)
                  .ref(Row.at(run.id))
                  .id(h.id("run", run.id))
                  .class("run")
                  .attrs({ role: "option", "aria-selected": `${run.id === selected}`, "data-status": run.status })
                  .on("click", Message.Clicked({ id: run.id }))
                  .children(
                    run.cover?.media === "image"
                      ? h.img
                          .class("run-cover")
                          .attrs({ src: filePath(run.id, run.cover.index), alt: "", loading: "lazy", decoding: "async" })
                      : h.div.class("run-cover").children(coverText(run)),
                    h.div.class("run-text").children(
                      h.p.class("run-name").children(
                        run.by === "terminal" ? "From the terminal" : runName(run),
                        run.id === best && h.span.class("mark").children("Best")
                      ),
                      h.p.class("run-changes").children(changesOf(run, runs)),
                      h.p.class("run-facts").children(factsOf(run, now))
                    )
                  )
              )
            ),
        runs.length >= limit &&
          h.button.attr("type", "button").on("click", Message.PressedOlder()).children("Show older runs")
      )
  }
})
