/** Runs of one text-to-image workflow made by hand, for the tests of what is read from several. */
import { Array, DateTime, Predicate, Record, String } from "effect"
import { isLink } from "../../src/internal/apiGraph.ts"
import type { RunRecord } from "../../src/records/index.ts"
import { runOf } from "./runs.ts"

export type Workflow = Record.ReadonlyRecord<string, RunRecord.RecordedNode>
export type Inputs = RunRecord.RecordedNode["inputs"]
export type More = Partial<RunRecord.RunRecord>

export interface Settings {
  readonly seed?: number
  readonly steps?: number
  readonly cfg?: number
  readonly sampler?: string
  readonly model?: string
  readonly text?: string
  readonly width?: number
  readonly height?: number
  /** Whether the picture goes through an upscaler. */
  readonly upscale?: boolean
}

export const node = (classType: string, inputs: Inputs): RunRecord.RecordedNode => ({ class_type: classType, inputs })

export const workflow = (settings: Settings = {}): Workflow => {
  const { upscale = true } = settings
  return {
    "4": node("CheckpointLoaderSimple", { ckpt_name: settings.model ?? "ink.safetensors" }),
    "5": node("EmptyLatentImage", { width: settings.width ?? 1152, height: settings.height ?? 768, batch_size: 1 }),
    "6": node("CLIPTextEncode", { text: settings.text ?? "~3f2a9c01b2c3", clip: ["4", 1] }),
    "7": node("CLIPTextEncode", { text: "~77aa01b2c3d4", clip: ["4", 1] }),
    "3": node("KSampler", {
      seed: settings.seed ?? 1,
      steps: settings.steps ?? 28,
      cfg: settings.cfg ?? 6,
      sampler_name: settings.sampler ?? "euler",
      denoise: 1,
      model: ["4", 0],
      positive: ["6", 0],
      negative: ["7", 0],
      latent_image: ["5", 0]
    }),
    "8": node("VAEDecode", { samples: ["3", 0], vae: ["4", 2] }),
    ...(upscale
      ? {
          "10": node("UpscaleModelLoader", { model_name: "4x.pth" }),
          "11": node("ImageUpscaleWithModel", { upscale_model: ["10", 0], image: ["8", 0] })
        }
      : {}),
    "9": node("SaveImage", { filename_prefix: "~5f0c1ab2c3d4", images: [upscale ? "11" : "8", 0] })
  }
}

/** The workflow without the upscaler, with some of its nodes changed and others added. */
export const plainWith = (nodes: Workflow = {}, settings: Settings = {}): Workflow => ({
  ...workflow({ ...settings, upscale: false }),
  ...nodes
})

/** One of its nodes with some inputs changed. */
export const changed = (id: string, inputs: Inputs): Workflow =>
  Record.map(
    Record.filter(workflow({ upscale: false }), (_, key) => key === id),
    (each) => node(each.class_type, { ...each.inputs, ...inputs })
  )

/** With nodes that the model goes through on its way to the sampler, one after the other. */
export const through = (nodes: Workflow): Workflow => {
  const [last, linked] = Array.mapAccum(Record.toEntries(nodes), "4", (from, [at, each]) => [
    at,
    [at, node(each.class_type, { ...each.inputs, model: [from, 0] })] as const
  ])
  return plainWith({ ...Record.fromEntries(linked), ...changed("3", { model: [last, 0] }) })
}

export const lora = (file: string, strength = 1): RunRecord.RecordedNode =>
  node("LoraLoaderModelOnly", { lora_name: `${file}.safetensors`, strength_model: strength })

/** With a picture to begin with. */
export const editing = (image: string): Workflow =>
  plainWith({ "12": node("LoadImage", { image }), "5": node("VAEEncode", { pixels: ["12", 0], vae: ["4", 2] }) })

/** With a picture that a ControlNet goes by. */
export const posed = (strength: number): Workflow =>
  plainWith({
    "33": node("ControlNetApply", { strength, conditioning: ["6", 0], image: ["34", 0] }),
    "34": node("LoadImage", { image: "~aaaaaaaaaaaa" }),
    ...changed("3", { positive: ["33", 0] })
  })

export const outOfMemory = (at: string, classType = "KSampler", gib = 6.75): More => ({
  outcome: {
    _tag: "Failed",
    node: at,
    classType,
    exceptionType: "torch.OutOfMemoryError",
    outOfMemory: true,
    message: `CUDA out of memory. Tried to allocate ${gib} GiB`
  }
})

/** ComfyUI said nothing of the prompt. */
export const unheard: More = { promptId: undefined, queued: undefined, running: undefined }

export const failed = (at: string, classType = "KSampler", more: { readonly [key: string]: string } = {}): More => ({
  outcome: { _tag: "Failed", node: at, classType, outOfMemory: false, message: "~0123456789ab", ...more }
})

export const refused = (...problems: ReadonlyArray<RunRecord.Problem>): More => ({
  outcome: { _tag: "Refused", error: "PromptValidationError", problems }
})

/** What a sampler took. `loading` is what its model took to get to the GPU, before the first step. */
export const sampled = (steps: number, stepMs: number, loading = 0): RunRecord.NodeRun => ({
  ms: loading + steps * stepMs,
  turns: 1,
  steps,
  firstStepMs: loading + stepMs,
  timedSteps: steps - 1,
  timedMs: (steps - 1) * stepMs
})

/** A run in which these nodes ran one after the other, for so many milliseconds. The rest was cached. */
export const timed = (ran: Record.ReadonlyRecord<string, RunRecord.NodeRun | number>): More => {
  const nodes = Record.map(ran, (each) => (Predicate.isNumber(each) ? { ms: each, turns: 1 } : each))
  return { running: 40, ended: Array.reduce(Record.values(nodes), 40, (sum, { ms }) => sum + ms), nodes }
}

/**
 * What a run took. `loading` is what the model took to load, half of it in the sampler. Without it,
 * the model was loaded already.
 */
export const took = ({ loading = 0, stepMs = 250, steps = 28 } = {}): More =>
  timed({
    ...(loading > 0 ? { "4": loading / 2, "6": 200, "7": 100 } : {}),
    "3": sampled(steps, stepMs, loading / 2),
    "8": 500,
    "11": 1500,
    "9": 100
  })

// The nodes that one reads from. Those are done when it fails.
const before = (of: Workflow, id: string): ReadonlyArray<string> =>
  Array.flatMap(Record.values(of[id]?.inputs ?? {}), (value) =>
    isLink(value) ? [value[0], ...before(of, value[0])] : []
  )

export const server = {
  url: "http://127.0.0.1:8188",
  devices: [{ name: "cuda:0 NVIDIA GeForce RTX 4090", vramTotal: 24e9 }],
  bootId: "boot-1"
}

const isWorkflow = (of: Settings | Workflow): of is Workflow =>
  Array.some(Record.values<string, unknown>({ ...of }), (each) => Predicate.hasProperty(each, "class_type"))

const minute = DateTime.makeUnsafe("2026-03-14T15:09:00Z")

/** The run that started in this second, of a prompt of its own. What it does not say that it ran was cached. */
export const run = (second: number, of: Settings | Workflow, more: More = {}): RunRecord.RunRecord => {
  const its = isWorkflow(of) ? of : workflow(of)
  const { nodes = {}, outcome } = more
  const isFailed = Predicate.isTagged(outcome, "Failed")
  const had = isFailed && outcome.node !== undefined ? before(its, outcome.node) : Record.keys(its)
  const made = runOf(
    second,
    {},
    {
      startedAt: DateTime.add(minute, { seconds: second }),
      promptId: `0a0b0c0d-0000-4000-9000-0000000000${String.padStart(`${second}`, 2, "0")}`,
      server,
      workflow: its,
      cached: Array.filter(Array.dedupe(had), (id) => !Record.has(nodes, id)),
      ...more
    }
  )
  return { lastEvent: made.running ?? made.queued, ...made }
}

export const id = (second: number): RunRecord.RunId => runOf(second, {}).id
