/** Records made by hand, for the tests of what reads them. */
import { Array, DateTime, Record } from "effect"
import { RunRecord } from "../../src/records/index.ts"

export const at = DateTime.makeUnsafe("2026-03-14T15:09:26.535Z")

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

/** How long each node of `workflow` takes when nothing is cached. */
export const allRan = { "4": 4_000, "1": 100, "6": 500, "3": 9_000, "8": 400 }

/** A run that started in `second`, and whose nodes ran one after the other for as long as `ran` says. */
export const runOf = (
  second: number,
  ran: Record.ReadonlyRecord<string, number>,
  more: Partial<RunRecord.RunRecord> = {}
): RunRecord.RunRecord => {
  // In the order of the workflow, since an object lists such ids by number.
  const order = Array.filter(["4", "1", "6", "3", "8"], (id) => Record.has(ran, id))
  const [ended, turns] = Array.mapAccum(order, 1_000, (start, node) => {
    const end = start + (Record.has(ran, node) ? (ran[node] ?? 0) : 0)
    return [end, { node, start, end }]
  })
  return {
    version: 1,
    id: RunRecord.RunId.make(`20260314-1509${second}000-5f0c${second}`),
    startedAt: at,
    writtenAt: at,
    key: "3f2a9c01",
    workflow: workflow(),
    queued: 200,
    running: 1_000,
    ended,
    outcome: { _tag: "Succeeded", files: 1 },
    cached: [],
    nodes: Record.map(ran, (ms) => ({ ms, turns: 1 })),
    turns,
    ...more
  }
}
