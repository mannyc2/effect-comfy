import { assert, describe, it } from "@effect/vitest"
import { Array, Option } from "effect"
import { PromptValidationError } from "../../../src/ComfyError.ts"
import { lackedBy } from "../../../src/pool/internal/lacking.ts"

/** ComfyUI's refusal of a node for what is wrong with each of its inputs. */
const refusal = (...issues: ReadonlyArray<readonly [type: string, inputName: string, reason: string]>) =>
  new PromptValidationError({
    message: "Prompt outputs failed validation",
    errorType: "prompt_outputs_failed_validation",
    nodeErrors: {
      "1": {
        classType: "Blend",
        dependentOutputs: ["2"],
        errors: Array.map(issues, ([type, inputName, reason]) => ({
          type,
          message: "Refused",
          details: `${inputName} - ${reason}`,
          extraInfo: { inputName }
        }))
      }
    }
  })

const missing = (inputName: string) => ["custom_validation_failed", inputName, "Invalid image file: photo.png"] as const

describe("lackedBy", () => {
  it("gives a file once that two inputs of a node name", () => {
    assert.deepStrictEqual(
      lackedBy(refusal(missing("base"), missing("top"))),
      Option.some([{ filename: "photo.png", subfolder: "", type: "input" }])
    )
  })

  it("gives none when every ComfyUI would refuse the node for something else too", () => {
    const tooSmall = ["value_smaller_than_min", "opacity", "Value -1 smaller than min of 0"] as const
    assert.deepStrictEqual(lackedBy(refusal(missing("base"), tooSmall)), Option.none())
  })
})
