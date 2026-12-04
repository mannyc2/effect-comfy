/**
 * Thin HTML view over the shared `ConsoleMonitorLogic` from
 * `@effect-comfy/console-data`.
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
import { Array } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component } from "effect/ui"
import { Html } from "effect/ui/html"
import type { ComfyClient } from "effect-comfy"

/**
 * Web view of `ConsoleMonitorLogic` without data layers provided (for `Scene`
 * tests and custom layer wiring).
 *
 * @since 0.0.0
 * @category components
 */
export const ConsoleMonitorNoDeps = Html.component(ConsoleMonitorLogic).make({
  view: (h, model) =>
    h.section.attr("aria-label", "ComfyUI Monitor").children(
      h.nav.attr("aria-label", "Monitor tabs").children(
        h.button
          .attr("type", "button")
          .attr("aria-pressed", model.tab === "queue" ? "true" : "false")
          .on("click", ConsoleMonitorMessage.SelectedTab({ tab: "queue" }))
          .children("Queue"),
        h.button
          .attr("type", "button")
          .attr("aria-pressed", model.tab === "system" ? "true" : "false")
          .on("click", ConsoleMonitorMessage.SelectedTab({ tab: "system" }))
          .children("System")
      ),
      model.notice !== null &&
        h.p
          .attr("role", "status")
          .children(
            model.notice,
            " ",
            h.button.attr("type", "button").on("click", ConsoleMonitorMessage.DismissedNotice()).children("Dismiss")
          ),
      model.error !== null && h.p.attr("role", "alert").children(model.error),
      model.tab === "queue"
        ? AsyncResult.match(h.queries.queue, {
            onInitial: () => h.p("Loading queue…"),
            onFailure: ({ cause }) => h.p.attr("role", "alert").children(formatCauseError(cause)),
            onSuccess: ({ value: queue }) =>
              h.div(
                h.p(formatQueueSummary(queue)),
                h.div(
                  h.button
                    .attr("type", "button")
                    .prop("disabled", model.busyAction !== null)
                    .on("click", ConsoleMonitorMessage.RequestedInterrupt())
                    .children(model.busyAction === "interrupt" ? "Interrupting…" : "Interrupt"),
                  h.button
                    .attr("type", "button")
                    .prop("disabled", model.busyAction !== null || queue.pending.length === 0)
                    .on("click", ConsoleMonitorMessage.RequestedClearPending())
                    .children(model.busyAction === "clear" ? "Clearing…" : "Clear pending")
                ),
                h.h2("Running"),
                queue.running.length === 0
                  ? h.p("No running prompt.")
                  : h.ul(
                      ...Array.map(queue.running, (entry) => h.li.key(entry.promptId).children(formatQueueEntry(entry)))
                    ),
                h.h2("Pending"),
                queue.pending.length === 0
                  ? h.p("No pending prompts.")
                  : h.ul(
                      ...Array.map(queue.pending, (entry) =>
                        h.li.key(entry.promptId).children(
                          h.button
                            .attr("type", "button")
                            .attr("aria-pressed", model.selectedPromptId === entry.promptId ? "true" : "false")
                            .on("click", ConsoleMonitorMessage.SelectedPrompt({ promptId: entry.promptId }))
                            .children(formatQueueEntry(entry)),
                          " ",
                          h.button
                            .attr("type", "button")
                            .prop("disabled", model.busyAction !== null)
                            .on("click", ConsoleMonitorMessage.RequestedCancelPrompt({ promptId: entry.promptId }))
                            .children("Cancel")
                        )
                      )
                    )
              )
          })
        : AsyncResult.match(h.queries.stats, {
            onInitial: () => h.p("Loading system stats…"),
            onFailure: ({ cause }) => h.p.attr("role", "alert").children(formatCauseError(cause)),
            onSuccess: ({ value: stats }) =>
              h.div(
                h.h2("System"),
                h.p(formatSystemSummary(stats)),
                h.h3("Devices"),
                h.ul(
                  ...Array.map(stats.devices, (device, index) =>
                    h.li.key(`${device.name}-${index}`).children(formatDeviceLine(device))
                  )
                )
              )
          })
    )
})

/**
 * Web `ConsoleMonitor` with `ComfyDataLayer` provided; requires only
 * `ComfyClient`.
 *
 * @since 0.0.0
 * @category components
 */
export const ConsoleMonitor: Component.Provided<
  typeof ConsoleMonitorNoDeps,
  ComfyDataServices,
  ComfyClient.ComfyClient
> = Component.provide(ConsoleMonitorNoDeps, ComfyDataLayer)
