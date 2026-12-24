/**
 * Shared, host-agnostic Effect UI logic for the ComfyUI console monitor.
 *
 * Written once with `Component.define(...).logic(...)` and zero host imports,
 * then rendered across Web (`Html.component`), terminal (`OpenTui.component`),
 * and native macOS / iOS / Android (`Native.component`) hosts.
 *
 * @since 0.0.0
 */
import { Array, Option, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, UiSchema } from "effect/ui"
import { ComfySchema, type QueueState } from "effect-comfy"
import { CancelQueued, ClearQueue, InterruptPrompt } from "./commands.ts"
import { formatRequestError } from "./format.ts"
import { LiveQueue, SystemStats } from "./queries.ts"

/**
 * Active section of the monitor.
 *
 * @since 0.0.0
 * @category models
 */
export const ConsoleTab = Schema.Literals(["queue", "system"])

/**
 * @since 0.0.0
 * @category models
 */
export type ConsoleTab = typeof ConsoleTab.Type

/**
 * Busy mutation currently in flight, if any.
 *
 * @since 0.0.0
 * @category models
 */
export const ConsoleAction = Schema.Literals(["interrupt", "cancel", "clear"])

/**
 * @since 0.0.0
 * @category models
 */
export type ConsoleAction = typeof ConsoleAction.Type

/**
 * Seed props for `ConsoleMonitorLogic`.
 *
 * @since 0.0.0
 * @category models
 */
export const ConsoleMonitorProps = Schema.Struct({
  initialTab: Schema.optional(ConsoleTab)
})

/**
 * @since 0.0.0
 * @category models
 */
export type ConsoleMonitorProps = typeof ConsoleMonitorProps.Type

/**
 * Shared UI state owned by `ConsoleMonitorLogic`. Fetched server data stays in
 * `queries` (`SystemStats`, `LiveQueue`) and is never duplicated here.
 *
 * @since 0.0.0
 * @category models
 */
export const ConsoleMonitorModel = Schema.Struct({
  tab: ConsoleTab,
  selectedPromptId: Schema.NullOr(ComfySchema.PromptId),
  busyAction: Schema.NullOr(ConsoleAction),
  notice: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String)
})

/**
 * @since 0.0.0
 * @category models
 */
export type ConsoleMonitorModel = typeof ConsoleMonitorModel.Type

/**
 * Host-neutral intent messages. Each host maps its gestures (clicks, keyboard
 * shortcuts, native presses) to these messages.
 *
 * @since 0.0.0
 * @category messages
 */
export const ConsoleMonitorMessage = UiSchema.TaggedEnum({
  SelectedTab: { tab: ConsoleTab },
  SelectedPrompt: { promptId: ComfySchema.PromptId },
  RequestedInterrupt: {},
  RequestedCancelPrompt: { promptId: ComfySchema.PromptId },
  RequestedCancelSelected: {},
  RequestedClearPending: {},
  DismissedNotice: {},
  SucceededAction: { notice: Schema.String },
  FailedAction: { reason: Schema.String }
})

/**
 * @since 0.0.0
 * @category messages
 */
export type ConsoleMonitorMessage = typeof ConsoleMonitorMessage.Type

const ConsoleMonitorDef = Component.define({
  name: "ConsoleMonitor",
  props: ConsoleMonitorProps,
  model: ConsoleMonitorModel,
  message: ConsoleMonitorMessage,
  queries: {
    stats: { query: SystemStats, args: () => ({}) },
    queue: { query: LiveQueue, args: () => ({}) }
  },
  // Never restore an in-flight action or transient banner across history nav.
  restore: (model) => ({
    ...model,
    busyAction: null,
    notice: null,
    error: null
  })
})

const mapCommand = (
  successNotice: string
): {
  readonly onSuccess: () => ConsoleMonitorMessage
  readonly onFailure: (error: Parameters<typeof formatRequestError>[0]) => ConsoleMonitorMessage
} => ({
  onSuccess: () => ConsoleMonitorMessage.SucceededAction({ notice: successNotice }),
  onFailure: (error) => ConsoleMonitorMessage.FailedAction({ reason: formatRequestError(error) })
})

const cancelPatch = (promptId: ComfySchema.PromptId) => ({
  busyAction: "cancel" as const,
  selectedPromptId: (current: ComfySchema.PromptId | null) => (current === promptId ? null : current),
  notice: null,
  error: null
})

const cancelCommand = (promptId: ComfySchema.PromptId) =>
  CancelQueued.make({ promptIds: [promptId] }).pipe(Command.match(mapCommand(`Cancelled ${promptId}`)))

// The prompt the queue shows as running, so that one started since is left
// alone. With several, or none known, nothing says which one is meant.
const interruptTarget = (queue: AsyncResult.AsyncResult<QueueState.QueueState, unknown>) =>
  Option.match(
    AsyncResult.isSuccess(queue) && queue.value.running.length === 1 ? Array.head(queue.value.running) : Option.none(),
    {
      onNone: () => ({ any: true }) as const,
      onSome: ({ promptId }) => ({ promptId })
    }
  )

/**
 * Host-agnostic component logic for the ComfyUI monitor.
 *
 * Test directly with `Story.make(ConsoleMonitorLogic, {})`, or supply a view in
 * any host with `Html.component(ConsoleMonitorLogic)`,
 * `OpenTui.component(ConsoleMonitorLogic)`, or
 * `Native.component(ConsoleMonitorLogic)`.
 *
 * @since 0.0.0
 * @category components
 */
export const ConsoleMonitorLogic = ConsoleMonitorDef.logic({
  init: ({ props }) => ({
    tab: props.initialTab ?? "queue",
    selectedPromptId: null,
    busyAction: null,
    notice: null,
    error: null
  }),
  update: {
    SelectedTab: ($, { tab }) => $.evolve({ tab, error: null }),
    SelectedPrompt: ($, { promptId }) => $.evolve({ selectedPromptId: promptId }),
    RequestedInterrupt: ($) =>
      $.model.busyAction !== null
        ? $.model
        : $.evolve({ busyAction: "interrupt", notice: null, error: null }).run(
            InterruptPrompt.make({ target: interruptTarget($.queries.queue) }).pipe(
              Command.match(mapCommand("Interrupted running prompt"))
            )
          ),
    RequestedCancelPrompt: ($, { promptId }) =>
      $.model.busyAction !== null ? $.model : $.evolve(cancelPatch(promptId)).run(cancelCommand(promptId)),
    RequestedCancelSelected: ($) => {
      if ($.model.busyAction !== null) {
        return $.model
      }
      const target =
        $.model.selectedPromptId ??
        Option.getOrNull(
          Option.flatMap(AsyncResult.value($.queries.queue), (queue) =>
            Option.map(Array.get(queue.pending, 0), (entry) => entry.promptId)
          )
        )
      return target === null ? $.model : $.evolve(cancelPatch(target)).run(cancelCommand(target))
    },
    RequestedClearPending: ($) =>
      $.model.busyAction !== null
        ? $.model
        : $.evolve({
            busyAction: "clear",
            selectedPromptId: null,
            notice: null,
            error: null
          }).run(ClearQueue.make({}).pipe(Command.match(mapCommand("Cleared pending queue")))),
    DismissedNotice: ($) => $.evolve({ notice: null, error: null }),
    SucceededAction: ($, { notice }) => $.evolve({ busyAction: null, notice, error: null }),
    FailedAction: ($, { reason }) => $.evolve({ busyAction: null, notice: null, error: reason })
  },
  head: ({ model, queries }) => {
    if (model.tab === "system") {
      return [Head.title("ComfyUI System")]
    }
    const count = Option.map(AsyncResult.value(queries.queue), (queue) => queue.remaining)
    return [
      Head.title(
        Option.match(count, {
          onNone: () => "ComfyUI Queue",
          onSome: (remaining) => `ComfyUI Queue (${remaining})`
        })
      )
    ]
  }
})
