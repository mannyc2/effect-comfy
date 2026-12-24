/**
 * Pure formatting and URL helpers shared across Web, OpenTUI, and Native views.
 *
 * @since 0.0.0
 */
import { ByteSize, Cause, Match, Option, String } from "effect"
import { UrlParams } from "effect/http"
import type { ComfyError, ComfySchema, QueueState } from "effect-comfy"

/**
 * Formats a byte count using binary units (`B`, `KiB`, `MiB`, `GiB`, `TiB`).
 *
 * @since 0.0.0
 * @category formatting
 */
export const formatBytes = (bytes: number): string =>
  !Number.isFinite(bytes) || bytes <= 0
    ? "0 B"
    : ByteSize.format(ByteSize.bytes(Math.round(bytes)), { system: "binary", precision: 1 })

/**
 * Summarizes a compute device's free and total VRAM.
 *
 * @since 0.0.0
 * @category formatting
 */
export const formatDeviceMemory = (device: typeof ComfySchema.Device.Type): string =>
  `${formatBytes(device.vram_free)} / ${formatBytes(device.vram_total)} free`

/**
 * Formats one device line (`name (type): free / total free`).
 *
 * @since 0.0.0
 * @category formatting
 */
export const formatDeviceLine = (device: typeof ComfySchema.Device.Type): string =>
  `${device.name} (${device.type}): ${formatDeviceMemory(device)}`

/**
 * Summarizes the ComfyUI server runtime (`OS`, Python, and ComfyUI version).
 *
 * @since 0.0.0
 * @category formatting
 */
export const formatSystemSummary = (stats: ComfySchema.SystemStats, separator = " · "): string =>
  `OS: ${stats.system.os}${separator}Python ${stats.system.python_version}${
    stats.system.comfyui_version === undefined ? "" : `${separator}ComfyUI ${stats.system.comfyui_version}`
  }`

/**
 * Formats one queue entry label (`#<queueNumber> <promptId>`).
 *
 * @since 0.0.0
 * @category formatting
 */
export const formatQueueEntry = (entry: ComfySchema.QueueEntry): string => `#${entry.queueNumber} ${entry.promptId}`

/**
 * Summarizes a `QueueState` snapshot into a short status line.
 *
 * @since 0.0.0
 * @category formatting
 */
export const formatQueueSummary = (queue: QueueState.QueueState): string =>
  `${queue.running.length} running, ${queue.pending.length} pending`

/**
 * Turns a `ComfyRequestError` into a human-readable notice for UI views.
 *
 * @since 0.0.0
 * @category formatting
 */
export const formatRequestError = (error: ComfyError.ComfyRequestError): string =>
  Match.valueTags(error.reason, {
    ComfyUnreachable: () => "ComfyUI server is unreachable",
    ErrorStatus: ({ message, status }) => `HTTP ${status}: ${message}`,
    InvalidAnswer: ({ message, status }) => `Invalid response (${status}): ${message}`
  })

/**
 * Turns a query failure `Cause` into a human-readable alert string.
 *
 * @since 0.0.0
 * @category formatting
 */
export const formatCauseError = (cause: Cause.Cause<ComfyError.ComfyRequestError>): string =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () => Cause.pretty(cause),
    onSome: (error) => formatRequestError(error)
  })

const trimTrailingSlash = String.replace(/\/+$/g, "")

const encodeSegment = (segment: string): string => encodeURIComponent(String.toWellFormed(segment))

/**
 * Builds a relative URL pointing at `ComfyHost`'s auth-gated `/images/:filename`
 * proxy route so browsers and native image views can display saved outputs.
 *
 * @since 0.0.0
 * @category urls
 */
export const imageUrl = (ref: ComfySchema.ImageRef, basePath = "/images"): string => {
  const prefix = trimTrailingSlash(basePath)
  const params = UrlParams.fromInput([
    ...(ref.subfolder !== undefined && ref.subfolder !== "" ? ([["subfolder", ref.subfolder]] as const) : []),
    ...(ref.type !== undefined && ref.type !== "output" ? ([["type", ref.type]] as const) : [])
  ])
  const query = UrlParams.toString(params)
  const path = `${prefix}/${encodeSegment(ref.filename)}`
  return query === "" ? path : `${path}?${query}`
}

/**
 * Builds a cache-busted relative URL for `ComfyHost`'s `/previews/:promptId`
 * live preview route.
 *
 * @since 0.0.0
 * @category urls
 */
export const previewUrl = (promptId: ComfySchema.PromptId, previewCount: number, basePath = "/previews"): string =>
  `${trimTrailingSlash(basePath)}/${encodeSegment(promptId)}?v=${previewCount}`
