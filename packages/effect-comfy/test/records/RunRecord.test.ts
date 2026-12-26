/** What `RunRecord`'s getters make of a record. */
import { assert, describe, it } from "@effect/vitest"
import { DateTime } from "effect"
import { RunRecord } from "../../src/records/index.ts"
import { at, begun, failed, idAt, runOf, succeeded } from "./runs.ts"

const after = (ms: number) => DateTime.add(at, { milliseconds: ms })
const unfinished = { ended: undefined, outcome: undefined }

describe("how a run stands", () => {
  it.each<readonly [status: RunRecord.Status, outcome: RunRecord.Outcome]>([
    ["succeeded", succeeded],
    ["failed", failed],
    ["interrupted", { _tag: "Interrupted" }],
    ["stopped", { _tag: "Stopped" }],
    ["refused", { _tag: "Refused", error: "TemplateInvalid", problems: [] }],
    ["broken", { _tag: "Broken", error: "ErrorStatus", status: 502 }]
  ])("is %s, however long ago it ended", (status, outcome) => {
    assert.strictEqual(RunRecord.statusOf(begun(idAt(1), { outcome }), after(1_000_000)), status)
  })

  it.each<readonly [status: RunRecord.Status, silentMs: number]>([
    ["running", 0],
    ["running", 20_000],
    ["lost", 20_001]
  ])("is %s when its record was last written %i ms ago", (status, silentMs) => {
    assert.strictEqual(RunRecord.statusOf(begun(idAt(1)), after(silentMs)), status)
  })
})

describe("where the time of a run went", () => {
  const times = (record: RunRecord.RunRecord, now: number) => RunRecord.timesOf(record, after(now))
  const inNode = { ...unfinished, writtenAt: after(10_000), nodes: { "3": { ms: 0, turns: 1, since: 2_000 } } }

  it.each<readonly [name: string, more: Partial<RunRecord.RunRecord>, now: number, expected: Partial<RunRecord.Times>]>(
    [
      [
        "nodes that run at once count once",
        {
          turns: [
            { node: "3", start: 3_500, end: 6_000 },
            { node: "1", start: 1_500, end: 4_000 },
            { node: "2", start: 2_000, end: 3_000 }
          ],
          ended: 7_000
        },
        0,
        { total: 7_000, preparing: 200, waiting: 800, running: 6_000, outsideNodes: 1_500 }
      ],
      ["it goes on while the run does", inNode, 12_000, { total: 12_000, running: 11_000, outsideNodes: 1_000 }],
      ["a lost run lasted until it was last heard of", inNode, 90_000, { total: 10_000, outsideNodes: 1_000 }],
      [
        "a clock that was set back makes no run shorter than its events",
        { ...unfinished, lastEvent: 3_000 },
        -60_000,
        { total: 3_000 }
      ],
      [
        "it is all before the queue for a run that never was in it",
        { queued: undefined, running: undefined, ended: 300 },
        0,
        { total: 300, preparing: 300, waiting: undefined, running: undefined, outsideNodes: undefined }
      ],
      [
        "a prompt that is still in the queue waits",
        { ...unfinished, running: undefined },
        5_000,
        { total: 5_000, preparing: 200, waiting: 4_800, running: undefined, outsideNodes: undefined }
      ],
      [
        "a prompt that someone else queued was followed until it ran",
        { queued: undefined, ended: 4_000 },
        0,
        { preparing: 1_000, waiting: undefined, running: 3_000 }
      ],
      [
        "rounding makes no time less than none",
        { turns: [{ node: "3", start: 1_000, end: 5_000.1 }], ended: 5_000 },
        0,
        { running: 4_000, outsideNodes: 0 }
      ],
      [
        "the turns that a long loop left out are missed",
        { turnsLeftOut: 1, ended: 4_000 },
        0,
        { outsideNodes: undefined }
      ]
    ]
  )("%s", (_, more, now, expected) => {
    assert.deepInclude(times(runOf(1, {}, more), now), expected)
  })
})

describe("what a record tells of the models", () => {
  it("names each file once, those of a LoRA list only when they are on", () => {
    const nodes = {
      "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "sdxl/ink.safetensors", strength: 1 } },
      "2": {
        class_type: "Power Lora Loader (rgthree)",
        inputs: {
          lora_1: { on: true, lora: "fine.safetensors", strength: 0.8 },
          lora_2: { on: false, lora: "unused.safetensors", strength: 1 },
          lora_3: { on: true, lora: null, strength: 1 }
        }
      },
      "3": { class_type: "CLIPTextEncode", inputs: { text: "~3f2a9c01b2c3", clip: ["1", 1] } },
      "4": { class_type: "VAELoader", inputs: { vae_name: "sdxl/ink.safetensors" } }
    }
    assert.deepStrictEqual(RunRecord.modelsOf(begun(idAt(1), { workflow: nodes })), [
      "sdxl/ink.safetensors",
      "fine.safetensors"
    ])
    assert.deepStrictEqual(RunRecord.modelsOf(begun(idAt(1))), [])
  })
})

describe("how fast a node was", () => {
  it.each<readonly [name: string, run: Partial<RunRecord.NodeRun>, expected: number | undefined]>([
    ["is counted from its first step on", { steps: 20, timedSteps: 19, timedMs: 2_000 }, 9.5],
    ["is not known of one step", { steps: 1, timedSteps: 0, timedMs: 0 }, undefined],
    ["is not known when no step came after the first ones", { steps: 4, timedSteps: 0, timedMs: 500 }, undefined],
    ["is not known of steps that took no time", { steps: 4, timedSteps: 3, timedMs: 0 }, undefined],
    ["is not known without steps", {}, undefined]
  ])("%s", (_, run, expected) => {
    assert.strictEqual(RunRecord.stepsPerSecond({ ms: 9_000, turns: 1, ...run }), expected)
  })
})
