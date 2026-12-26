/** Python tracebacks where ComfyUI and its custom nodes put them: they name paths of the server. */
import type { ComfyError } from "../src/index.ts"

export const traceback = ['  File "/srv/comfyui/custom_nodes/x.py", line 42, in validate\n']

/** Why ComfyUI refuses node 3: a traceback at its own key, and one under a key that a custom node chose. */
export const nodeErrors = {
  "3": {
    class_type: "KSampler",
    dependent_outputs: ["9"],
    errors: [
      {
        type: "exception_during_inner_validation",
        message: "Exception when validating inner node",
        details: "seed: invalid",
        extra_info: {
          input_name: "seed",
          exception_type: "ValueError",
          traceback,
          linked_node: ["2", 0],
          cause: { kind: "lookup", traceback }
        }
      }
    ]
  }
}

/** ComfyUI's answer to a workflow that it refuses for `nodeErrors`. */
export const refusal = {
  error: {
    type: "prompt_outputs_failed_validation",
    message: "Prompt outputs failed validation",
    details: null,
    extra_info: { exception_type: "ValueError", traceback }
  },
  node_errors: nodeErrors
}

/** What a client is given of a refusal. */
export type Report = Pick<ComfyError.PromptValidationError, "extraInfo" | "nodeErrors">

/** What it is given of `refusal`: with its tracebacks, or without. */
export const reported = (kept: { readonly traceback?: ReadonlyArray<string> }): Report => ({
  extraInfo: { exceptionType: "ValueError", ...kept },
  nodeErrors: {
    "3": {
      classType: "KSampler",
      dependentOutputs: ["9"],
      errors: [
        {
          type: "exception_during_inner_validation",
          message: "Exception when validating inner node",
          details: "seed: invalid",
          extraInfo: {
            inputName: "seed",
            exceptionType: "ValueError",
            linked_node: ["2", 0],
            cause: { kind: "lookup", ...kept },
            ...kept
          }
        }
      ]
    }
  }
})
