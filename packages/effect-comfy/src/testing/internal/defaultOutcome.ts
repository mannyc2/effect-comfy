/** What a prompt does when no test says: what the class types in its workflow tell. */
import { Array, Option, Record, Result } from "effect"
import { outputImage, previewBytes } from "./fixtures.ts"
import { classTypeOf, workflowOf } from "./nodes.ts"
import { Outcome, type Played, type Step } from "./outcome.ts"
import { scenarioNode } from "./scenarios.ts"
import { type Job } from "./state.ts"

const firstStep: typeof Step.Type = { value: 1, max: 2 }

const secondStep: typeof Step.Type = { value: 2, max: 2, preview: { format: "jpeg", image: previewBytes } }

// `KSampler`, `KSamplerAdvanced`, `SamplerCustom`, `SamplerCustomAdvanced` and those named like them.
const isSampler = (classType: string): boolean => /^(KSampler|SamplerCustom)/u.test(classType)

/** The node a workflow with no output node, which ComfyUI refuses, gives its image at. */
const madeUpOutput = "9"

/**
 * What a `Default` prompt does (the module doc): every node runs, or none
 * when the workflow `ranBefore`; samplers take two steps, and each output
 * node that takes an image gives `outputImage`.
 */
export const defaultOutcome = (job: Job, ranBefore: boolean): Played => {
  const workflow = workflowOf(job.prompt)
  const imageNodes = Array.isReadonlyArrayNonEmpty(job.outputsToExecute) ? job.imageOutputs : [madeUpOutput]
  const outputs = Record.fromIterableWith(imageNodes, (node) => [node, { images: [outputImage] }])
  if (ranBefore) {
    return Outcome.cases.Succeed.make({ cached: [...Record.keys(workflow), ...imageNodes], outputs })
  }
  const busy = scenarioNode(job.prompt, "Busy")
  const progress = Record.filterMap(workflow, (_, node) =>
    isSampler(classTypeOf(workflow, node)) || Option.contains(busy, node)
      ? Result.succeed([firstStep, secondStep])
      : Result.failVoid
  )
  return Option.firstSomeOf([
    Option.map(scenarioNode(job.prompt, "Fails"), (nodeId) =>
      Outcome.cases.Fail.make({
        outputs,
        progress,
        nodeId,
        exceptionType: "torch.OutOfMemoryError",
        message: "CUDA out of memory",
        traceback: ["  File ...\n"]
      })
    ),
    Option.map(scenarioNode(job.prompt, "Interrupted"), (nodeId) =>
      Outcome.cases.Interrupt.make({ outputs, progress: { ...progress, [nodeId]: [firstStep] }, nodeId })
    )
  ]).pipe(Option.getOrElse(() => Outcome.cases.Succeed.make({ outputs, progress })))
}
