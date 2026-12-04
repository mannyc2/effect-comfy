/**
 * Thin native Fabric view (`@effect/ui-native`, targeting macOS via
 * `react-native-macos` as well as iOS and Android without React) over the
 * exact same `ConsoleMonitorLogic` from `@effect-comfy/console-data`.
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
import * as Native from "@effect/ui-native/Native"
import { Pressable } from "@effect/ui-native/kit/Pressable"
import { Array } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component } from "effect/ui"
import type { ComfyClient } from "effect-comfy"

const tabStyle = (active: boolean): Native.ViewStyle => ({
  paddingVertical: 6,
  paddingHorizontal: 12,
  borderRadius: 6,
  backgroundColor: active ? "#2563eb" : "#e5e7eb"
})

const actionButtonStyle: Native.ViewStyle = {
  paddingVertical: 6,
  paddingHorizontal: 10,
  borderRadius: 6,
  backgroundColor: "#f3f4f6"
}

/**
 * Native Fabric view of `ConsoleMonitorLogic` without data layers provided.
 *
 * @since 0.0.0
 * @category components
 */
export const NativeMonitorNoDeps = Native.component(ConsoleMonitorLogic).make({
  view: (h, model) =>
    h.scroll
      .style({ flex: 1 })
      .contentContainerStyle({ padding: 16, gap: 12 })
      .children(
        h.text.style({ fontSize: 20, fontWeight: "700" }).children("effect-comfy Native"),
        h.view.style({ flexDirection: "row", gap: 8 }).children(
          Pressable(h, {
            onPress: ConsoleMonitorMessage.SelectedTab({ tab: "queue" }),
            props: { pressedStyle: { opacity: 0.7 } }
          })
            .prop("testID", "tab-queue")
            .style(tabStyle(model.tab === "queue"))
            .children(h.text.style({ color: model.tab === "queue" ? "#ffffff" : "#111827" }).children("Queue")),
          Pressable(h, {
            onPress: ConsoleMonitorMessage.SelectedTab({ tab: "system" }),
            props: { pressedStyle: { opacity: 0.7 } }
          })
            .prop("testID", "tab-system")
            .style(tabStyle(model.tab === "system"))
            .children(h.text.style({ color: model.tab === "system" ? "#ffffff" : "#111827" }).children("System"))
        ),
        model.notice !== null &&
          h.view.style({ flexDirection: "row", gap: 8 }).children(
            h.text.style({ color: "#15803d" }).children(model.notice),
            Pressable(h, {
              onPress: ConsoleMonitorMessage.DismissedNotice()
            })
              .prop("testID", "btn-dismiss")
              .children(h.text("Dismiss"))
          ),
        model.error !== null && h.text.style({ color: "#dc2626" }).children(model.error),
        model.tab === "queue"
          ? AsyncResult.match(h.queries.queue, {
              onInitial: () => h.text("Loading queue..."),
              onFailure: ({ cause }) => h.text.style({ color: "#dc2626" }).children(formatCauseError(cause)),
              onSuccess: ({ value: queue }) =>
                h.view.style({ gap: 10 }).children(
                  h.text(formatQueueSummary(queue)),
                  h.view.style({ flexDirection: "row", gap: 8 }).children(
                    Pressable(h, {
                      onPress: ConsoleMonitorMessage.RequestedInterrupt(),
                      props: { disabled: model.busyAction !== null, pressedStyle: { opacity: 0.7 } }
                    })
                      .prop("testID", "btn-interrupt")
                      .style(actionButtonStyle)
                      .children(h.text(model.busyAction === "interrupt" ? "Interrupting..." : "Interrupt")),
                    Pressable(h, {
                      onPress: ConsoleMonitorMessage.RequestedClearPending(),
                      props: {
                        disabled: model.busyAction !== null || queue.pending.length === 0,
                        pressedStyle: { opacity: 0.7 }
                      }
                    })
                      .prop("testID", "btn-clear")
                      .style(actionButtonStyle)
                      .children(h.text(model.busyAction === "clear" ? "Clearing..." : "Clear pending"))
                  ),
                  h.text.style({ fontWeight: "600" }).children("Running"),
                  queue.running.length === 0
                    ? h.text("No running prompt.")
                    : h.view
                        .style({ gap: 4 })
                        .children(
                          ...Array.map(queue.running, (entry) =>
                            h.text.key(entry.promptId).children(formatQueueEntry(entry))
                          )
                        ),
                  h.text.style({ fontWeight: "600" }).children("Pending"),
                  queue.pending.length === 0
                    ? h.text("No pending prompts.")
                    : h.view.style({ gap: 6 }).children(
                        ...Array.map(queue.pending, (entry) =>
                          h.view
                            .key(entry.promptId)
                            .style({ flexDirection: "row", gap: 8 })
                            .children(
                              Pressable(h, {
                                onPress: ConsoleMonitorMessage.SelectedPrompt({ promptId: entry.promptId })
                              })
                                .prop("testID", `row-pending-${entry.promptId}`)
                                .children(
                                  h.text(
                                    `${model.selectedPromptId === entry.promptId ? "* " : ""}${formatQueueEntry(entry)}`
                                  )
                                ),
                              Pressable(h, {
                                onPress: ConsoleMonitorMessage.RequestedCancelPrompt({ promptId: entry.promptId }),
                                props: { disabled: model.busyAction !== null }
                              })
                                .prop("testID", `btn-cancel-${entry.promptId}`)
                                .style(actionButtonStyle)
                                .children(h.text("Cancel"))
                            )
                        )
                      )
                )
            })
          : AsyncResult.match(h.queries.stats, {
              onInitial: () => h.text("Loading system stats..."),
              onFailure: ({ cause }) => h.text.style({ color: "#dc2626" }).children(formatCauseError(cause)),
              onSuccess: ({ value: stats }) =>
                h.view
                  .style({ gap: 8 })
                  .children(
                    h.text.style({ fontWeight: "600" }).children("System"),
                    h.text(formatSystemSummary(stats)),
                    h.text.style({ fontWeight: "600" }).children("Devices"),
                    h.view
                      .style({ gap: 4 })
                      .children(
                        ...Array.map(stats.devices, (device, index) =>
                          h.text.key(`${device.name}-${index}`).children(formatDeviceLine(device))
                        )
                      )
                  )
            })
      )
})

/**
 * Native `NativeMonitor` with `ComfyDataLayer` provided; requires only
 * `ComfyClient`.
 *
 * @since 0.0.0
 * @category components
 */
export const NativeMonitor: Component.Provided<typeof NativeMonitorNoDeps, ComfyDataServices, ComfyClient.ComfyClient> =
  Component.provide(NativeMonitorNoDeps, ComfyDataLayer)
