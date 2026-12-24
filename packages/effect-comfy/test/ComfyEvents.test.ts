/**
 * The messages of ComfyUI's asset scan, asset export, agent and chat, its
 * feature flags, and its binary frames. The recordings in `test/recorded` have
 * none of the text ones but the flags, so these are written from ComfyUI
 * 0.50.0's source: `app/assets/seeder.py`, `app/asset_export.py`,
 * `app/agent_host.py`, `app/chat.py`, `comfy_extras/nodes_chat.py` and
 * `server.py`.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Formatter, Option } from "effect"
import { ComfyEvents, ComfySchema } from "../src/index.ts"

const { cases } = ComfyEvents.ServerEvent
const promptId = ComfySchema.PromptId.make("6f1c2f9e-6f5b-4d1c-9a55-0d6f0f7f4c11")

const decodeText = (type: string, data: unknown) => ComfyEvents.decodeFrame(Formatter.formatJson({ type, data }))

const u32 = (value: number) => [0, 0, 0, value]
const utf8 = (text: string) => Array.fromIterable(new TextEncoder().encode(text))
const prefixed = (text: string) => [...u32(utf8(text).length), ...utf8(text)]
const decodeBytes = (...parts: ReadonlyArray<ReadonlyArray<number>>) =>
  ComfyEvents.decodeFrame(Uint8Array.from(Array.flatten(parts)))

const progressText = (text: string, id?: ComfySchema.PromptId) =>
  Option.some(cases.ProgressText.make({ promptId: id, nodeId: "10:3", text }))

const jpeg = [0xff, 0xd8, 0xff, 0xe0, 1, 2]
const png = [0x89, 0x50, 0x4e, 0x47, 1, 2]

describe("ComfyEvents.decodeFrame, text messages", () => {
  it.effect("reads the feature flags, those with a type and the rest as sent", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        decodeText("feature_flags", { max_upload_size: 1024, node_replacements: "yes", server_boot_id: "b1" }),
        Option.some(cases.FeatureFlags.make({ features: { max_upload_size: 1024, server_boot_id: "b1" } }))
      )
    })
  )

  it.effect("reads every message of an asset scan", () =>
    Effect.sync(() => {
      const roots = ["models", "input", "output"]
      assert.deepStrictEqual(
        [
          decodeText("assets.seed.started", { roots, total: 12, phase: "fast" }),
          decodeText("assets.seed.started", { roots, phase: "enrich" }),
          decodeText("assets.seed.progress", { phase: "fast", scanned: 5, total: 12, created: 4 }),
          decodeText("assets.seed.progress", { phase: "enrich", enriched: 3 }),
          decodeText("assets.seed.fast_complete", { roots, created: 10, skipped: 2, total: 12 }),
          decodeText("assets.seed.enrich_complete", { roots, enriched: 10 }),
          decodeText("assets.seed.completed", {
            phase: "full",
            total: 12,
            created: 10,
            enriched: 10,
            skipped: 2,
            elapsed: 1.234
          }),
          decodeText("assets.seed.cancelled", { scanned: 5, total: 12, created: 4 }),
          decodeText("assets.seed.paused", {}),
          decodeText("assets.seed.resumed", {}),
          decodeText("assets.seed.error", { message: "Database dependencies not available" })
        ],
        Array.map(
          [
            cases.AssetsSeedStarted.make({ roots, total: 12, phase: "fast" }),
            cases.AssetsSeedStarted.make({ roots, phase: "enrich" }),
            cases.AssetsSeedProgress.make({ phase: "fast", scanned: 5, total: 12, created: 4 }),
            cases.AssetsSeedProgress.make({ phase: "enrich", enriched: 3 }),
            cases.AssetsSeedFastComplete.make({ roots, created: 10, skipped: 2, total: 12 }),
            cases.AssetsSeedEnrichComplete.make({ roots, enriched: 10 }),
            cases.AssetsSeedCompleted.make({
              phase: "full",
              total: 12,
              created: 10,
              enriched: 10,
              skipped: 2,
              elapsedSeconds: 1.234
            }),
            cases.AssetsSeedCancelled.make({ scanned: 5, total: 12, created: 4 }),
            cases.AssetsSeedPaused.make({}),
            cases.AssetsSeedResumed.make({}),
            cases.AssetsSeedError.make({ message: "Database dependencies not available" })
          ],
          (event) => Option.some(event)
        )
      )
    })
  )

  it.effect("reads an asset export, finished and failed", () =>
    Effect.sync(() => {
      const sent = {
        task_id: "t1",
        assets_total: 2,
        assets_attempted: 2,
        assets_failed: 0,
        bytes_total: 100,
        bytes_processed: 100
      }
      const event = {
        taskId: "t1",
        assetsTotal: 2,
        assetsAttempted: 2,
        assetsFailed: 0,
        bytesTotal: 100,
        bytesProcessed: 100
      }
      assert.deepStrictEqual(
        decodeText("asset_export", { ...sent, progress: 1, status: "completed", export_name: "a.zip" }),
        Option.some(
          cases.AssetExport.make({
            ...event,
            progress: 1,
            status: "completed",
            exportName: "a.zip",
            error: undefined,
            usedJobTimeFallback: false
          })
        )
      )
      assert.deepStrictEqual(
        decodeText("asset_export", {
          ...sent,
          progress: 0.5,
          status: "failed",
          error: null,
          used_job_time_fallback: true
        }),
        Option.some(
          cases.AssetExport.make({
            ...event,
            progress: 0.5,
            status: "failed",
            exportName: undefined,
            error: undefined,
            usedJobTimeFallback: true
          })
        )
      )
    })
  )

  it.effect("reads the agent's state", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        [
          decodeText("agent_status", { state: "ready" }),
          decodeText("agent_status", { state: "failed", reason: "spawn_failed", frontend_outdated: true })
        ],
        [
          Option.some(cases.AgentStatus.make({ state: "ready", reason: undefined, frontendOutdated: false })),
          Option.some(cases.AgentStatus.make({ state: "failed", reason: "spawn_failed", frontendOutdated: true }))
        ]
      )
    })
  )

  it.effect("reads a chat: waiting for input, its messages, and the end of the wait", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        decodeText("chat.waiting", {
          prompt_id: promptId,
          request_id: "r1",
          node_id: "3",
          input_node_id: "1",
          generator_node_id: "2",
          filename: "chat-001",
          history: [{ message_id: "m0", kind: "user", text: "hi" }],
          assets_enabled: true
        }),
        Option.some(
          cases.ChatWaiting.make({
            promptId,
            requestId: "r1",
            nodeId: "3",
            inputNodeId: "1",
            generatorNodeId: "2",
            filename: "chat-001",
            history: [{ messageId: "m0", kind: "user", text: "hi", replacements: [], mediaTags: [] }],
            assetsEnabled: true
          })
        )
      )
      const text = "Here: <image>a cat</image>"
      const items = [{ filename: "chat_1.png", subfolder: "", type: "temp", kind: "image" }] as const
      assert.deepStrictEqual(
        decodeText("chat.output", {
          prompt_id: promptId,
          node_id: "3",
          message_id: "m1",
          kind: "assistant",
          text,
          replacements: [{ start: 6, end: 26, items }],
          media_tags: ["image"]
        }),
        Option.some(
          cases.ChatOutput.make({
            promptId,
            nodeId: "3",
            message: {
              messageId: "m1",
              kind: "assistant",
              text,
              replacements: [{ start: 6, end: 26, items }],
              mediaTags: ["image"]
            }
          })
        )
      )
      assert.deepStrictEqual(
        decodeText("chat.input_closed", { prompt_id: promptId, request_id: "r1", node_id: "3" }),
        Option.some(cases.ChatInputClosed.make({ promptId, requestId: "r1", nodeId: "3" }))
      )
    })
  )
})

describe("ComfyEvents.decodeFrame, binary messages", () => {
  it.effect("reads a preview without its prompt, by its format", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        [decodeBytes(u32(1), u32(1), jpeg), decodeBytes(u32(1), u32(2), png)],
        [
          Option.some(cases.UnlabeledPreview.make({ format: "jpeg", image: Uint8Array.from(jpeg) })),
          Option.some(cases.UnlabeledPreview.make({ format: "png", image: Uint8Array.from(png) }))
        ]
      )
    })
  )

  it.effect("skips a frame of the preview type that holds something else", () =>
    Effect.sync(() => {
      // An unknown format, a header of a custom node's own before the image, and no image.
      assert.deepStrictEqual(
        [decodeBytes(u32(1), u32(3), jpeg), decodeBytes(u32(1), u32(1), u32(7), jpeg), decodeBytes(u32(1), u32(1))],
        [Option.none(), Option.none(), Option.none()]
      )
    })
  )

  it.effect("reads progress text, with its prompt or in the form older ComfyUIs send", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        [
          decodeBytes(u32(3), prefixed(promptId), prefixed("10:3"), utf8("Iteration 1 / 4 ✓")),
          decodeBytes(u32(3), prefixed(promptId), prefixed("10:3")),
          decodeBytes(u32(3), prefixed(""), prefixed("10:3"), utf8("no run")),
          decodeBytes(u32(3), prefixed("10:3"), utf8("Status: Queued")),
          decodeBytes(u32(3), prefixed("10:3"), utf8("ok")),
          decodeBytes(u32(3), prefixed("10:3"))
        ],
        [
          progressText("Iteration 1 / 4 ✓", promptId),
          progressText("", promptId),
          progressText("no run"),
          progressText("Status: Queued"),
          progressText("ok"),
          progressText("")
        ]
      )
    })
  )

  it.effect("skips frames cut short and types ComfyUI does not have", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        [
          decodeBytes([0, 0, 3]),
          decodeBytes(u32(3), [0, 0]),
          decodeBytes(u32(3), u32(9), utf8("ab")),
          decodeBytes(u32(4), u32(9), utf8("{}")),
          decodeBytes(u32(9), u32(1), jpeg)
        ],
        Array.makeBy(5, () => Option.none())
      )
    })
  )
})
