/**
 * How long a recorded run took, and how much of that went into loading models.
 *
 * ComfyUI doesn't report loading by itself, but it shows in two places: a node that
 * reads a file does nothing else, and a sampler moves its model to the GPU before
 * its first step. Where ComfyUI has the add-on, it is known.
 */
import { Option, Record } from "effect"
import { type RunRecord, stepsPerSecond } from "../RunRecord.ts"
import type { Node } from "./facts.ts"
import { heldUpIn } from "./spent.ts"

/** What a node took, in milliseconds. */
export interface NodeTime {
  /** All of it, without loading a model. */
  readonly work: number
  readonly loading: number
  /** Whether the add-on noted that, so that nothing has to be guessed. */
  readonly isNoted: boolean
  /** Whether loading is all that it does. */
  readonly isLoader: boolean
  /** The steps it reported, how long it took to its first one, and how long each took after that. */
  readonly steps: number | undefined
  readonly firstStep: number | undefined
  readonly perStep: number | undefined
}

export interface Timing {
  /** From when ComfyUI began with the run to its end, in milliseconds. */
  readonly ms: number
  /** Of each node that ran, by id. One whose result was cached has none. */
  readonly nodes: ReadonlyMap<string, NodeTime>
}

// ComfyUI's loaders are called so, and those of node packs too. One that names no model file may only
// read a picture.
const isLoader = ({ classType, models }: Node): boolean =>
  /load/i.test(classType) && (models.length > 0 || /checkpoint|clip|control|gguf|lora|model|unet|vae/i.test(classType))

/** None for a run that did not begin, or has not ended. */
export const timingOf = (record: RunRecord, byId: ReadonlyMap<string, Node>): Option.Option<Timing> => {
  const { ended, nodes, running } = record
  if (running === undefined || ended === undefined) {
    return Option.none()
  }
  const noted = heldUpIn(record)
  const times = new Map<string, NodeTime>()
  for (const [id, run] of Record.toEntries(nodes)) {
    const node = byId.get(id)
    const rate = stepsPerSecond(run)
    const perStep = rate === undefined ? undefined : 1000 / rate
    const isLoading = node !== undefined && isLoader(node)
    // Of a node with several turns the add-on has notes of one.
    const known = Option.filter(Record.get(noted, id), () => run.turns === 1)
    const loading = Option.match(known, {
      onNone: () =>
        isLoading
          ? run.ms
          : perStep === undefined || run.firstStepMs === undefined
            ? 0
            : Math.max(0, run.firstStepMs - perStep),
      // What a loader does besides is part of loading, whatever library it uses.
      onSome: ({ busy, loading: ms }) => (isLoading ? Math.max(0, run.ms - busy) : Math.min(ms, run.ms))
    })
    times.set(id, {
      work: run.ms - loading,
      loading,
      isNoted: Option.isSome(known),
      isLoader: isLoading,
      steps: run.steps,
      firstStep: run.firstStepMs,
      perStep
    })
  }
  return Option.some({ ms: ended - running, nodes: times })
}
