/**
 * One frame of ComfyUI's WebSocket, and the event it is. `test/recorded` reads
 * the frames of real runs; these are the messages no recording has, and what
 * only an odd frame shows. They are written from ComfyUI 0.50.0's source:
 * `execution.py`, `app/assets/seeder.py`, `app/asset_export.py`,
 * `app/agent_host.py`, `app/chat.py`, `comfy_extras/nodes_chat.py` and
 * `server.py`.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Formatter, Option, Record } from "effect"
import { ComfyEvents, ComfySchema } from "../src/index.ts"

const { cases } = ComfyEvents.ServerEvent
const promptId = ComfySchema.PromptId.make("6f1c2f9e-6f5b-4d1c-9a55-0d6f0f7f4c11")

type Row = readonly [what: string, type: string, data: unknown, event: ComfyEvents.ServerEvent]

const roots = ["models", "input", "output"]
const exported = {
  task_id: "t1",
  assets_total: 2,
  assets_attempted: 2,
  assets_failed: 0,
  bytes_total: 100,
  bytes_processed: 100
}
const exportOf = {
  taskId: "t1",
  assetsTotal: 2,
  assetsAttempted: 2,
  assetsFailed: 0,
  bytesTotal: 100,
  bytesProcessed: 100
}
const reply = "Here: <image>a cat</image>"
const items = [{ filename: "chat_1.png", subfolder: "", type: "temp", kind: "image" }] as const
const raised = { prompt_id: promptId, node_id: "5", node_type: "KSampler", traceback: [], current_inputs: {} }

const runs: ReadonlyArray<Row> = [
  [
    "an error, without the line break ComfyUI ends it in",
    "execution_error",
    { ...raised, exception_type: "RuntimeError", exception_message: "CUDA error\n" },
    cases.ExecutionError.make({
      promptId,
      nodeId: "5",
      classType: "KSampler",
      exceptionType: "RuntimeError",
      message: "CUDA error"
    })
  ],
  [
    "an error without words, which its type stands in for",
    "execution_error",
    { ...raised, exception_type: "AssertionError", exception_message: "\n" },
    cases.ExecutionError.make({
      promptId,
      nodeId: "5",
      classType: "KSampler",
      exceptionType: "AssertionError",
      message: "AssertionError"
    })
  ],
  [
    "a blocked output, which ComfyUI sends as an error",
    "execution_error",
    { ...raised, exception_type: "ExecutionBlocked", exception_message: "Execution Blocked: no mask" },
    cases.ExecutionBlocked.make({
      promptId,
      nodeId: "5",
      classType: "KSampler",
      message: "Execution Blocked: no mask"
    })
  ],
  [
    "an interrupt between two nodes",
    "execution_interrupted",
    { prompt_id: promptId, node_id: null },
    cases.ExecutionInterrupted.make({ promptId, nodeId: undefined })
  ],
  [
    "the state of nodes, one of them in a subgraph",
    "progress_state",
    {
      prompt_id: promptId,
      workflow_id: "wf-1",
      nodes: {
        "10:3": {
          value: 4,
          max: 20,
          state: "running",
          node_id: "10:3",
          prompt_id: promptId,
          display_node_id: "10",
          parent_node_id: "10",
          real_node_id: "3"
        },
        "9": { value: 1, max: 1, state: "finished", display_node_id: null, parent_node_id: null, real_node_id: null }
      }
    },
    cases.ProgressState.make({
      promptId,
      nodes: {
        "10:3": {
          nodeId: "10:3",
          value: 4,
          max: 20,
          state: "running",
          displayNodeId: "10",
          parentNodeId: "10",
          realNodeId: "3"
        },
        "9": { nodeId: "9", value: 1, max: 1, state: "finished" }
      }
    })
  ]
]

const server: ReadonlyArray<Row> = [
  [
    "feature flags, those with a type and the rest as sent",
    "feature_flags",
    { max_upload_size: 1024, node_replacements: "yes", server_boot_id: "b1" },
    cases.FeatureFlags.make({ features: { max_upload_size: 1024, server_boot_id: "b1" } })
  ],
  [
    "an agent that is ready",
    "agent_status",
    { state: "ready" },
    cases.AgentStatus.make({ state: "ready", reason: undefined, frontendOutdated: false })
  ],
  [
    "an agent that failed",
    "agent_status",
    { state: "failed", reason: "spawn_failed", frontend_outdated: true },
    cases.AgentStatus.make({ state: "failed", reason: "spawn_failed", frontendOutdated: true })
  ],
  [
    "a finished export",
    "asset_export",
    { ...exported, progress: 1, status: "completed", export_name: "a.zip" },
    cases.AssetExport.make({
      ...exportOf,
      progress: 1,
      status: "completed",
      exportName: "a.zip",
      error: undefined,
      usedJobTimeFallback: false
    })
  ],
  [
    "a failed export",
    "asset_export",
    { ...exported, progress: 0.5, status: "failed", error: null, used_job_time_fallback: true },
    cases.AssetExport.make({
      ...exportOf,
      progress: 0.5,
      status: "failed",
      exportName: undefined,
      error: undefined,
      usedJobTimeFallback: true
    })
  ]
]

const scan: ReadonlyArray<Row> = [
  [
    "a scan that starts",
    "assets.seed.started",
    { roots, total: 12, phase: "fast" },
    cases.AssetsSeedStarted.make({ roots, total: 12, phase: "fast" })
  ],
  [
    "one that cannot tell its total",
    "assets.seed.started",
    { roots, phase: "enrich" },
    cases.AssetsSeedStarted.make({ roots, phase: "enrich" })
  ],
  [
    "how far the fast pass is",
    "assets.seed.progress",
    { phase: "fast", scanned: 5, total: 12, created: 4 },
    cases.AssetsSeedProgress.make({ phase: "fast", scanned: 5, total: 12, created: 4 })
  ],
  [
    "how far the second pass is",
    "assets.seed.progress",
    { phase: "enrich", enriched: 3 },
    cases.AssetsSeedProgress.make({ phase: "enrich", enriched: 3 })
  ],
  [
    "the end of the fast pass",
    "assets.seed.fast_complete",
    { roots, created: 10, skipped: 2, total: 12 },
    cases.AssetsSeedFastComplete.make({ roots, created: 10, skipped: 2, total: 12 })
  ],
  [
    "the end of the second pass",
    "assets.seed.enrich_complete",
    { roots, enriched: 10 },
    cases.AssetsSeedEnrichComplete.make({ roots, enriched: 10 })
  ],
  [
    "the end of the scan",
    "assets.seed.completed",
    { phase: "full", total: 12, created: 10, enriched: 10, skipped: 2, elapsed: 1.234 },
    cases.AssetsSeedCompleted.make({
      phase: "full",
      total: 12,
      created: 10,
      enriched: 10,
      skipped: 2,
      elapsedSeconds: 1.234
    })
  ],
  [
    "a scan that was cancelled",
    "assets.seed.cancelled",
    { scanned: 5, total: 12, created: 4 },
    cases.AssetsSeedCancelled.make({ scanned: 5, total: 12, created: 4 })
  ],
  ["one that is paused", "assets.seed.paused", {}, cases.AssetsSeedPaused.make({})],
  ["one that goes on", "assets.seed.resumed", {}, cases.AssetsSeedResumed.make({})],
  [
    "one that failed",
    "assets.seed.error",
    { message: "no database" },
    cases.AssetsSeedError.make({ message: "no database" })
  ]
]

const chat: ReadonlyArray<Row> = [
  [
    "a run that waits for input",
    "chat.waiting",
    {
      prompt_id: promptId,
      request_id: "r1",
      node_id: "3",
      input_node_id: "1",
      generator_node_id: "2",
      filename: "chat-001",
      history: [{ message_id: "m0", kind: "user", text: "hi" }],
      assets_enabled: true
    },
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
  ],
  [
    "a reply with an image in it",
    "chat.output",
    {
      prompt_id: promptId,
      node_id: "3",
      message_id: "m1",
      kind: "assistant",
      text: reply,
      replacements: [{ start: 6, end: 26, items }],
      media_tags: ["image"]
    },
    cases.ChatOutput.make({
      promptId,
      nodeId: "3",
      message: {
        messageId: "m1",
        kind: "assistant",
        text: reply,
        replacements: [{ start: 6, end: 26, items }],
        mediaTags: ["image"]
      }
    })
  ],
  [
    "a run that waits no longer",
    "chat.input_closed",
    { prompt_id: promptId, request_id: "r1", node_id: "3" },
    cases.ChatInputClosed.make({ promptId, requestId: "r1", nodeId: "3" })
  ]
]

// Sent with `PromptServer.instance.send_sync`, which takes any type and data.
const custom: ReadonlyArray<Row> = [
  [
    "a message of a custom node, as it came",
    "crystools.monitor",
    { gpus: [{ vram: 0.5 }] },
    cases.Other.make({ type: "crystools.monitor", data: { gpus: [{ vram: 0.5 }] } })
  ],
  ["one whose data is a text", "b", "text", cases.Other.make({ type: "b", data: "text" })],
  ["one whose data is null", "a", null, cases.Other.make({ type: "a", data: null })],
  ["one without data", "c", undefined, cases.Other.make({ type: "c", data: null })],
  ["one named as a property of every object", "toString", 1, cases.Other.make({ type: "toString", data: 1 })]
]

describe("A text frame", () => {
  for (const [about, rows] of Record.toEntries({ runs, server, scan, chat, custom })) {
    it.each(rows)(`of ${about}: %s`, (_, type, data, event) => {
      assert.deepStrictEqual(ComfyEvents.decodeFrame(Formatter.formatJson({ type, data })), Option.some(event))
    })
  }

  // A node's `ui` goes through `json.dumps`, which writes a float that is no
  // number as a bare word.
  it("holds a NaN in what a node shows, which is read as null", () => {
    const frame = `{"type": "executed", "data": {"prompt_id": "${promptId}", "node": "9", "output": {"loss": [NaN, 0.5]}}}`
    assert.deepStrictEqual(
      ComfyEvents.decodeFrame(frame),
      Option.some(cases.Executed.make({ promptId, nodeId: "9", output: { loss: [null, 0.5] } }))
    )
  })

  it("of a type ComfyUI sends, in a shape it does not, is skipped", () => {
    const types = [
      "status",
      "execution_start",
      "execution_cached",
      "executing",
      "progress",
      "progress_state",
      "executed",
      "execution_success",
      "execution_error",
      "execution_interrupted",
      "logs",
      ...Array.map([...server, ...scan, ...chat], ([, type]) => type)
    ]
    for (const type of types) {
      assert.deepStrictEqual(ComfyEvents.decodeFrame(`{"type":"${type}","data":null}`), Option.none(), type)
    }
  })

  it.each(["not json", '{"data":{"type":"status"}}', '{"type":"progress_state","data":{"nodes":{}}}'])(
    "that is no message is skipped: %s",
    (frame) => {
      assert.deepStrictEqual(ComfyEvents.decodeFrame(frame), Option.none())
    }
  )
})

const u32 = (value: number) => [0, 0, 0, value]
const utf8 = (text: string) => Array.fromIterable(new TextEncoder().encode(text))
const prefixed = (text: string) => [...u32(utf8(text).length), ...utf8(text)]
const decodeBytes = (parts: ReadonlyArray<ReadonlyArray<number>>) =>
  ComfyEvents.decodeFrame(Uint8Array.from(Array.flatten(parts)))

const jpeg = [0xff, 0xd8, 0xff, 0xe0, 1, 2]
const png = [0x89, 0x50, 0x4e, 0x47, 1, 2]

const progressText = (text: string, id?: ComfySchema.PromptId) =>
  cases.ProgressText.make({ promptId: id, nodeId: "10:3", text })

// Each starts with a big-endian u32 for its type, from ComfyUI's `protocol.py`.
describe("A binary frame", () => {
  it.each([
    [
      "a JPEG preview",
      [u32(1), u32(1), jpeg],
      cases.UnlabeledPreview.make({ format: "jpeg", image: Uint8Array.from(jpeg) })
    ],
    [
      "a PNG preview",
      [u32(1), u32(2), png],
      cases.UnlabeledPreview.make({ format: "png", image: Uint8Array.from(png) })
    ],
    [
      "a node's text, and its prompt",
      [u32(3), prefixed(promptId), prefixed("10:3"), utf8("Iteration 1 / 4 \u2713")],
      progressText("Iteration 1 / 4 \u2713", promptId)
    ],
    ["an empty text", [u32(3), prefixed(promptId), prefixed("10:3")], progressText("", promptId)],
    ["a text sent outside a run", [u32(3), prefixed(""), prefixed("10:3"), utf8("no run")], progressText("no run")],
    ["a text from before 0.48", [u32(3), prefixed("10:3"), utf8("Status: Queued")], progressText("Status: Queued")],
    ["one shorter than a length", [u32(3), prefixed("10:3"), utf8("ok")], progressText("ok")],
    ["an empty one from before 0.48", [u32(3), prefixed("10:3")], progressText("")]
  ] as const)("is %s", (_, parts, event) => {
    assert.deepStrictEqual(decodeBytes(parts), Option.some(event))
  })

  it.each([
    ["of a preview in a format ComfyUI has not", [u32(1), u32(3), jpeg]],
    ["with bytes of a custom node's own before the image", [u32(1), u32(1), u32(7), jpeg]],
    ["of a preview without an image", [u32(1), u32(1)]],
    ["of a type ComfyUI has not", [u32(9), u32(1), jpeg]],
    ["cut short in its type", [[0, 0, 3]]],
    ["cut short in a length", [u32(3), [0, 0]]],
    ["cut short in a text", [u32(3), u32(9), utf8("ab")]],
    ["cut short in a preview's labels", [u32(4), u32(9), utf8("{}")]]
  ] as const)("%s is skipped", (_, parts) => {
    assert.deepStrictEqual(decodeBytes(parts), Option.none())
  })
})
