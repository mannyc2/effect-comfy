/** Several tries at one picture, for the tests of what may have been made already. */
import { Array } from "effect"
import type { RunHistory, RunRecord } from "../../src/records/index.ts"
import { changed, type More, node, plainWith, run, unheard, type Workflow } from "./pictures.ts"
import { fixTold, troubleOf } from "./telling.ts"

export const begun: More = { outcome: undefined, ended: undefined }
export const lost: More = { outcome: { _tag: "Broken", error: "ComfyUnreachable" }, queued: 200 }
export const dropped: More = { outcome: { _tag: "Broken", error: "PromptNotFound" }, queued: 200, running: undefined }
export const stopped: More = { outcome: { _tag: "Stopped" } }
export const interrupted: More = { outcome: { _tag: "Interrupted" } }
export const broken = (error: string, status?: number): More => ({ outcome: { _tag: "Broken", error, status } })
/** ComfyUI didn't let it in. */
export const turnedAway: More = { ...unheard, ...broken("ErrorStatus", 503) }

/** What is offered for a run, each with the run that did it already. */
export const offersOf = ({ fixes }: RunHistory.Trouble) => Array.map(fixes, (each) => [fixTold(each), each.done])
export const offers = (own: RunRecord.RunRecord, ...others: ReadonlyArray<RunRecord.RunRecord>) =>
  offersOf(troubleOf(own, others))

export const picture = (nodes: Workflow = {}) => plainWith({ ...changed("3", { seed: 2 }), ...nodes })
/** Another output, which saves what the picture began with. */
export const saving = (at: string): Workflow => ({ [at]: node("SaveLatent", { samples: ["5", 0] }) })

/** The same picture before it, with another seed. */
export const seeded = (of: Workflow, seed = 1): Workflow => ({
  ...of,
  "3": node("KSampler", { ...of["3"]?.inputs, seed })
})

/** Another try, which ComfyUI didn't let in. */
export const notLetIn = (of: Workflow = picture(), more: More = {}) =>
  run(20, of, { ...turnedAway, cached: [], ...more })

/** ComfyUI left a node out of what it queued, with all that reads from it. */
export const lacking = (at: string, classType: string, input: string): More => ({
  leftOut: [{ code: "required_input_missing", node: at, classType, input }]
})
