/** A run on its way: what it does now, how far it is, and its picture as far as it is made. */
import { Clock, Schema, Stream } from "effect"
import { PromptState } from "effect-comfy"
import { RunRecord } from "effect-comfy/records"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { RunStatus as Status } from "../../src/app/contract/AppSchema.ts"
import { previewPath } from "../../src/app/contract/paths.ts"
import { duration } from "../logic/format.ts"

export const RunStatusEvents = UiSchema.TaggedEnum({ PressedStop: {} })

const Message = UiSchema.TaggedEnum({
  Ticked: { now: Schema.Finite },
  PressedStop: {}
})

const clock = Subscription.make(
  "clock",
  Stream.tick("1 second").pipe(
    Stream.mapEffect(() => Clock.currentTimeMillis),
    Stream.map((now) => Message.Ticked({ now }))
  )
)

const headline = (status: Status, state: PromptState.PromptState, ahead: number | undefined): string => {
  if (status === "sending") {
    return "Sending it to ComfyUI, which may have to start first"
  }
  if (status === "queued") {
    return ahead === undefined || ahead === 0
      ? "Waiting for ComfyUI"
      : `Waiting: ${ahead} ${ahead === 1 ? "run is" : "runs are"} ahead of it`
  }
  return state.currentNodeTitle ?? state.currentNodeClass ?? "Running"
}

const steps = ({ progress, stepsPerSecond }: PromptState.PromptState): string | undefined => {
  // Many nodes report one step of one, which says nothing.
  if (progress === undefined || progress.max <= 1) {
    return undefined
  }
  const left = stepsPerSecond === undefined || stepsPerSecond <= 0 ? 0 : (progress.max - progress.value) / stepsPerSecond
  const count = `Step ${progress.value} of ${progress.max}`
  return left < 1 ? count : `${count}, about ${duration(Math.ceil(left) * 1000)} left`
}

// The server counts too, so that a browser whose clock is wrong shows no nonsense for long.
const elapsed = ({ elapsedMs = 0, startedAt }: PromptState.PromptState, now: number | null): number => {
  const since = startedAt === undefined || now === null ? 0 : now - startedAt
  return Math.floor(Math.max(elapsedMs, since) / 1000) * 1000
}

export const RunStatus = Html.component({
  name: "RunStatus",
  props: Schema.Struct({
    run: RunRecord.RunId,
    status: Status,
    state: PromptState.PromptState,
    ahead: Schema.optional(Schema.Int),
    /** The address of a picture that is shown, dimmed, until there is a preview. */
    still: Schema.NullOr(Schema.String),
    stopping: Schema.Boolean
  }),
  model: Schema.Struct({ now: Schema.NullOr(Schema.Finite) }),
  message: Message,
  events: RunStatusEvents
}).make({
  init: () => ({ now: null }),
  update: {
    Ticked: ($, { now }) => $.evolve({ now }),
    PressedStop: ($) => $.emit(RunStatusEvents.PressedStop())
  },
  subscriptions: () => [clock],
  view: (h, { now }) => {
    const { ahead, run, state, status, still, stopping } = h.props
    const hasPreview = state.previewCount > 0
    const picture = hasPreview ? previewPath(run, state.previewCount) : still
    const time = elapsed(state, now)
    return h.div.class("run-status").children(
      // One element for all of them: a browser shows its old picture until the next has arrived.
      picture !== null &&
        h.img
          .class("run-preview", !hasPreview && "still")
          .attrs({ src: picture, alt: hasPreview ? "The picture as far as it is made" : "" }),
      h.div.class("run-progress").children(
        h.p.class("run-doing").attr("role", "status").children(headline(status, state, ahead)),
        // Without a value it moves to and fro: nobody knows yet how long it takes.
        h.progress.attrs({
          "aria-label": "How far the run is",
          max: "1",
          value: status === "running" && state.overallProgress !== undefined ? `${state.overallProgress}` : undefined
        }),
        h.p.class("run-times").children(h.span(steps(state)), h.span(time > 0 && duration(time))),
        h.button
          .attr("type", "button")
          .disabled(stopping)
          .on("click", Message.PressedStop())
          .children(stopping ? "Stopping…" : "Stop")
      )
    )
  }
})
