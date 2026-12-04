/**
 * Thin OpenTUI terminal view over the shared `ConsoleMonitorLogic` from
 * `@effect-comfy/console-data`.
 *
 * Adds only terminal keyboard shortcuts and `OpenTuiCommand.quit()` on top of
 * the shared logic.
 *
 * @since 0.0.0
 */
import {
  ComfyDataLayer,
  type ComfyDataServices,
  ConsoleMonitorLogic,
  ConsoleMonitorMessage,
  formatCauseError,
  formatDeviceLine,
  formatQueueEntry,
  formatQueueSummary,
  formatSystemSummary
} from "@effect-comfy/console-data"
import { OpenTui, OpenTuiCommand, OpenTuiSubscription } from "@effect/ui-opentui"
import { Array } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, UiSchema } from "effect/ui"
import type { ComfyClient } from "effect-comfy"

/**
 * Terminal-only messages layered onto `ConsoleMonitorLogic`.
 *
 * @since 0.0.0
 * @category messages
 */
export const TuiMessage = UiSchema.TaggedEnum({
  PressedQuit: {}
})

/**
 * @since 0.0.0
 * @category messages
 */
export type TuiMessage = typeof TuiMessage.Type

/**
 * OpenTUI view of `ConsoleMonitorLogic` without data layers provided.
 *
 * @since 0.0.0
 * @category components
 */
export const TuiMonitorNoDeps = OpenTui.component(ConsoleMonitorLogic, {
  message: TuiMessage
}).make({
  update: {
    PressedQuit: ($) => $.run(OpenTuiCommand.quit())
  },
  subscriptions: () => [
    OpenTuiSubscription.shortcuts([
      { key: "1", message: ConsoleMonitorMessage.SelectedTab({ tab: "queue" }) },
      { key: "2", message: ConsoleMonitorMessage.SelectedTab({ tab: "system" }) },
      { key: "i", message: ConsoleMonitorMessage.RequestedInterrupt() },
      { key: "x", message: ConsoleMonitorMessage.RequestedCancelSelected() },
      { key: "c", message: ConsoleMonitorMessage.RequestedClearPending() },
      { key: "q", message: TuiMessage.PressedQuit() }
    ])
  ],
  view: (h, model) =>
    h.box
      .style({
        border: true,
        flexDirection: "column",
        padding: 1,
        gap: 1
      })
      .title("effect-comfy TUI")
      .children(
        h.box
          .style({ flexDirection: "row", gap: 2 })
          .children(
            h.box
              .on("mousedown", ConsoleMonitorMessage.SelectedTab({ tab: "queue" }))
              .children(h.text(model.tab === "queue" ? "[1] Queue *" : "[1] Queue")),
            h.box
              .on("mousedown", ConsoleMonitorMessage.SelectedTab({ tab: "system" }))
              .children(h.text(model.tab === "system" ? "[2] System *" : "[2] System"))
          ),
        model.notice !== null && h.text.style({ fg: "#22c55e" }).children(model.notice),
        model.error !== null && h.text.style({ fg: "#ef4444" }).children(model.error),
        model.tab === "queue"
          ? AsyncResult.match(h.queries.queue, {
              onInitial: () => h.text("Loading queue..."),
              onFailure: ({ cause }) => h.text.style({ fg: "#ef4444" }).children(formatCauseError(cause)),
              onSuccess: ({ value: queue }) =>
                h.box.style({ flexDirection: "column", gap: 1 }).children(
                  h.text(formatQueueSummary(queue)),
                  h.text.style({ fg: "#9ca3af" }).children("Running:"),
                  queue.running.length === 0
                    ? h.text("  (none)")
                    : h.box
                        .style({ flexDirection: "column" })
                        .children(
                          ...Array.map(queue.running, (entry) =>
                            h.text.key(entry.promptId).children(`  ${formatQueueEntry(entry)}`)
                          )
                        ),
                  h.text.style({ fg: "#9ca3af" }).children("Pending:"),
                  queue.pending.length === 0
                    ? h.text("  (none)")
                    : h.box.style({ flexDirection: "column" }).children(
                        ...Array.map(queue.pending, (entry) =>
                          h.box
                            .key(entry.promptId)
                            .on("mousedown", ConsoleMonitorMessage.SelectedPrompt({ promptId: entry.promptId }))
                            .children(
                              h.text(
                                `${model.selectedPromptId === entry.promptId ? "> " : "  "}${formatQueueEntry(entry)}`
                              )
                            )
                        )
                      )
                )
            })
          : AsyncResult.match(h.queries.stats, {
              onInitial: () => h.text("Loading system stats..."),
              onFailure: ({ cause }) => h.text.style({ fg: "#ef4444" }).children(formatCauseError(cause)),
              onSuccess: ({ value: stats }) =>
                h.box
                  .style({ flexDirection: "column", gap: 1 })
                  .children(
                    h.text(formatSystemSummary(stats, " | ")),
                    h.box
                      .style({ flexDirection: "column" })
                      .children(
                        ...Array.map(stats.devices, (device, index) =>
                          h.text.key(`${device.name}-${index}`).children(`  ${formatDeviceLine(device)}`)
                        )
                      )
                  )
            }),
        h.text
          .style({ fg: "#9ca3af" })
          .children(
            h.b("1/2"),
            ": tabs  ",
            h.b("i"),
            ": interrupt  ",
            h.b("x"),
            ": cancel  ",
            h.b("c"),
            ": clear  ",
            h.b("q"),
            ": quit"
          )
      )
})

/**
 * OpenTUI `TuiMonitor` with `ComfyDataLayer` provided; requires only
 * `ComfyClient`.
 *
 * @since 0.0.0
 * @category components
 */
export const TuiMonitor: Component.Provided<typeof TuiMonitorNoDeps, ComfyDataServices, ComfyClient.ComfyClient> =
  Component.provide(TuiMonitorNoDeps, ComfyDataLayer)
