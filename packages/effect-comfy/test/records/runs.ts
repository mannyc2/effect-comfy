/** Records made by hand, for the tests of what keeps and reads them. */
import { Array, DateTime, Option, Record, String } from "effect"
import { RunRecord } from "../../src/records/index.ts"

/** When each of them started. */
export const at = DateTime.makeUnsafe("2026-03-14T15:09:26.535Z")

/** The id of a run that started in this `second`. */
export const idAt = (second: number, digits = "000000") =>
  RunRecord.RunId.make(`20260314-1509${String.padStart(`${second}`, 2, "0")}000-${digits}`)

/** A record that says nothing yet but when its run started. */
export const begun = (id: RunRecord.RunId, more: Partial<RunRecord.RunRecord> = {}): RunRecord.RunRecord => ({
  version: 1,
  id,
  startedAt: at,
  writtenAt: at,
  key: "3f2a9c01",
  cached: [],
  nodes: {},
  turns: [],
  ...more
})

export const succeeded: RunRecord.Outcome = { _tag: "Succeeded", files: 1 }
export const failed: RunRecord.Outcome = { _tag: "Failed", outOfMemory: false, message: "~3f2a9c01b2c3" }

/** A text-to-image workflow that starts from an image, as a record has it. */
export const workflow = (
  changes: { readonly steps?: number; readonly text?: string } = {}
): Record.ReadonlyRecord<string, RunRecord.RecordedNode> => ({
  "1": { class_type: "LoadImage", inputs: { image: "~00000000000a" } },
  "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "ink.safetensors" } },
  "6": { class_type: "CLIPTextEncode", inputs: { text: changes.text ?? "~3f2a9c01b2c3", clip: ["4", 1] } },
  "3": { class_type: "KSampler", inputs: { steps: changes.steps ?? 20, positive: ["6", 0], latent_image: ["1", 0] } },
  "8": { class_type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["4", 2] } }
})

/** How long each node of `workflow` takes when nothing is cached: 14 seconds together. */
export const allRan = { "4": 4_000, "1": 100, "6": 500, "3": 9_000, "8": 400 }

/**
 * A run of `workflow` that started in this `second`, was queued after 200 ms
 * and ran from the first second on, one node after the other for as long as
 * `ran` says.
 */
export const runOf = (
  second: number,
  ran: Record.ReadonlyRecord<string, number>,
  more: Partial<RunRecord.RunRecord> = {}
): RunRecord.RunRecord => {
  // An object lists such ids by number, and these run in another order.
  const order = Array.filter(["4", "1", "6", "3", "8"], (id) => Record.has(ran, id))
  const [ended, turns] = Array.mapAccum(order, 1_000, (start, node) => {
    const end = start + Option.getOrThrow(Record.get(ran, node))
    return [end, { node, start, end }]
  })
  return begun(idAt(second), {
    workflow: workflow(),
    queued: 200,
    running: 1_000,
    ended,
    outcome: succeeded,
    nodes: Record.map(ran, (ms) => ({ ms, turns: 1 })),
    turns,
    ...more
  })
}
