/** How a record says that a run ended. */
import { assert, layer } from "@effect/vitest"
import { Effect, Stream } from "effect"
import { ComfyError, ComfySchema } from "../../src/index.ts"
import type { RunRecord } from "../../src/records/index.ts"
import { EditorWorkflow, Template, WorkflowProblem } from "../../src/workflow/index.ts"
import { promptId } from "../reported.ts"
import { Folder, recordOf } from "./recording.ts"

const Problem = WorkflowProblem.WorkflowProblem

const { RunEvent } = ComfySchema

const before = Stream.make(
  RunEvent.cases.Queued.make({ promptId, queueNumber: 1 }),
  RunEvent.cases.Started.make({ promptId })
)
const succeeded = RunEvent.cases.Succeeded.make({
  promptId,
  outputs: {
    "9": {
      images: [
        { filename: "a.png", subfolder: "", type: "output" },
        { filename: "b.png", subfolder: "", type: "temp" }
      ]
    }
  }
})
const requestError = (reason: ComfyError.ComfyRequestError["reason"]) => new ComfyError.ComfyRequestError({ reason })
const answered = requestError(new ComfyError.ErrorStatus({ status: 502, message: "Bad gateway" }))

const nodeErrors: ComfySchema.NodeErrors = {
  "4": {
    classType: "CheckpointLoaderSimple",
    dependentOutputs: ["9"],
    errors: [
      {
        type: "value_not_in_list",
        message: "Value not in list",
        details: "ckpt_name: 'gone.safetensors' not in []",
        extraInfo: { inputName: "ckpt_name" }
      }
    ]
  }
}

layer(Folder, { buildPerTest: true })("the outcome of a run", (it) => {
  it.effect.each<
    readonly [name: string, ending: Stream.Stream<ComfySchema.RunEvent, unknown>, outcome: RunRecord.Outcome]
  >([
    [
      "that succeeded has the files it saved, not its previews",
      Stream.succeed(succeeded),
      { _tag: "Succeeded", files: 1 }
    ],
    [
      "that had succeeded before something else failed",
      Stream.concat(Stream.succeed(succeeded), Stream.fail(answered)),
      { _tag: "Succeeded", files: 1 }
    ],
    ["whose events ended too soon", Stream.empty, { _tag: "Stopped" }],
    ["that was given up", Stream.fromEffect(Effect.interrupt), { _tag: "Stopped" }],
    [
      "that ran out of memory",
      Stream.fail(
        new ComfyError.RunFailed({
          promptId,
          nodeId: "3",
          classType: "KSampler",
          exceptionType: "torch.OutOfMemoryError",
          message: "CUDA out of memory. Tried to allocate 2.50 GiB. GPU 0 has a total capacity of 23.99 GiB"
        })
      ),
      {
        _tag: "Failed",
        node: "3",
        classType: "KSampler",
        exceptionType: "torch.OutOfMemoryError",
        outOfMemory: true,
        message: "CUDA out of memory. Tried to allocate 2.50 GiB"
      }
    ],
    [
      "that failed without saying where",
      Stream.fail(new ComfyError.RunFailed({ promptId, message: "No space left on device" })),
      { _tag: "Failed", outOfMemory: false, message: "No space left on device" }
    ],
    [
      "that someone interrupted in a node",
      Stream.fail(new ComfyError.RunInterrupted({ promptId, nodeId: "3" })),
      { _tag: "Interrupted", node: "3" }
    ],
    [
      "that someone interrupted between nodes",
      Stream.fail(new ComfyError.RunInterrupted({ promptId })),
      { _tag: "Interrupted" }
    ],
    [
      "that ComfyUI refused for a node",
      Stream.fail(
        new ComfyError.PromptValidationError({
          message: "Prompt outputs failed validation",
          errorType: "prompt_outputs_failed_validation",
          nodeErrors
        })
      ),
      {
        _tag: "Refused",
        error: "PromptValidationError",
        problems: [{ code: "value_not_in_list", node: "4", classType: "CheckpointLoaderSimple", input: "ckpt_name" }]
      }
    ],
    [
      "that ComfyUI refused as a whole",
      Stream.fail(
        new ComfyError.PromptValidationError({
          message: "Prompt has no outputs",
          errorType: "prompt_no_outputs",
          nodeErrors: {}
        })
      ),
      { _tag: "Refused", error: "PromptValidationError", problems: [{ code: "prompt_no_outputs" }] }
    ],
    [
      // ComfyUI 0.48 reports it outside of its report on the nodes.
      "that ComfyUI refused for a node class that it does not have",
      Stream.fail(
        new ComfyError.PromptValidationError({
          message: "Node 'FluxSampler' not found. The custom node may not be installed.",
          errorType: "missing_node_type",
          details: "Node ID '#7'",
          extraInfo: { nodeId: "7", classType: "FluxSampler", nodeTitle: "Mine" },
          nodeErrors: {}
        })
      ),
      {
        _tag: "Refused",
        error: "PromptValidationError",
        problems: [{ code: "missing_node_type", node: "7", classType: "FluxSampler" }]
      }
    ],
    [
      "that the template refused, with the input each problem is about",
      Stream.fail(
        new Template.TemplateInvalid({
          problems: [
            Problem.cases.UnknownChoice.make({
              nodeId: "12:5",
              classType: "LoadLoras",
              input: "loras.0.lora_name",
              name: "Loader.loras.0.lora_name",
              value: "eular",
              choices: WorkflowProblem.Choices.cases.Closest.make({ choices: ["euler"] })
            }),
            Problem.cases.MissingInput.make({ nodeId: "5", classType: "EmptyLatentImage", input: "width" }),
            Problem.cases.BadSettings.make({ message: "not a number" })
          ]
        })
      ),
      {
        _tag: "Refused",
        error: "TemplateInvalid",
        problems: [
          { code: "UnknownChoice", node: "12:5", classType: "LoadLoras", input: "loras.0.lora_name" },
          { code: "MissingInput", node: "5", classType: "EmptyLatentImage", input: "width" },
          { code: "BadSettings" }
        ]
      }
    ],
    [
      "that the conversion refused",
      Stream.fail(
        new EditorWorkflow.ConversionFailed({
          problems: [
            Problem.cases.Unresolved.make({ nodeId: "3", classType: "KSampler", input: "model", reason: "no source" })
          ]
        })
      ),
      {
        _tag: "Refused",
        error: "ConversionFailed",
        problems: [{ code: "Unresolved", node: "3", classType: "KSampler", input: "model" }]
      }
    ],
    [
      "whose saved workflow is not there",
      Stream.fail(new ComfyError.WorkflowNotFound({ path: ComfySchema.WorkflowPath.make("a.json") })),
      { _tag: "Refused", error: "WorkflowNotFound", problems: [] }
    ],
    [
      "that lost ComfyUI",
      Stream.fail(requestError(new ComfyError.ComfyUnreachable({}))),
      { _tag: "Broken", error: "ComfyUnreachable" }
    ],
    [
      "that ComfyUI answered with an error",
      Stream.fail(answered),
      { _tag: "Broken", error: "ErrorStatus", status: 502 }
    ],
    [
      "whose prompt is gone",
      Stream.fail(new ComfyError.PromptNotFound({ promptId })),
      { _tag: "Broken", error: "PromptNotFound" }
    ],
    ["that failed with an error of no kind", Stream.fail("a text"), { _tag: "Broken", error: "UnknownError" }],
    ["that broke", Stream.die("broken"), { _tag: "Broken", error: "Defect" }]
  ])("%s", ([, ending, outcome]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual((yield* recordOf(Stream.concat(before, ending))).outcome, outcome)
      // It is the same for a run that never got into the queue.
      assert.deepStrictEqual((yield* recordOf(ending)).outcome, outcome)
    })
  )
})
