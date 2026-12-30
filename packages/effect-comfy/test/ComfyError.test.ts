import { assert, describe, it } from "@effect/vitest"
import { Array, Predicate, String } from "effect"
import { ComfyError, ComfySchema, PromptState } from "../src/index.ts"

const promptId = ComfySchema.PromptId.make("00000000-0000-4000-8000-000000000001")

// A prompt ComfyUI queued whole, with no report.
const queuedWhole: ComfySchema.Queued = { promptId, queueNumber: 1 }

const failed = (exceptionType: string | undefined, message: string) =>
  new ComfyError.RunFailed({ promptId, message, ...(exceptionType === undefined ? {} : { exceptionType }) })

const issue = (
  type: string,
  message: string,
  details: string,
  extraInfo: ComfySchema.ExtraInfo = {}
): ComfySchema.ValidationIssue => ({ type, message, details, extraInfo })

const node = (classType: string, ...errors: ReadonlyArray<ComfySchema.ValidationIssue>): ComfySchema.NodeError => ({
  classType,
  dependentOutputs: ["9"],
  errors
})

const rejected = (
  nodeErrors: ComfySchema.NodeErrors,
  fields: { readonly errorType?: string; readonly details?: string; readonly extraInfo?: ComfySchema.ExtraInfo } = {}
) =>
  new ComfyError.PromptValidationError({
    message: "Prompt outputs failed validation",
    errorType: "prompt_outputs_failed_validation",
    ...fields,
    nodeErrors
  })

// What a file-loading node's own check reports for `input` (`x` in
// ComfyUI's `f"{x} - {r}"`).
const invalidFile = (input: string, reason: string) =>
  issue("custom_validation_failed", "Custom validation failed for node", `${input} - ${reason}`, { inputName: input })

const notInList = (input: string, value: unknown, inputConfig: unknown) =>
  issue(
    "value_not_in_list",
    "Value not in list",
    `${input}: ${Predicate.isString(value) ? `'${value}'` : "..."} not in ...`,
    {
      inputName: input,
      inputConfig,
      receivedValue: value
    }
  )

describe("validationIssues", () => {
  it("lists every issue with its node, from a rejection or a prompt queued without some outputs", () => {
    const report = {
      "3": node("KSampler", issue("value_bigger_than_max", "Value 200 bigger than max of 100", "cfg")),
      "10": node(
        "LoadImage",
        invalidFile("image", "Invalid image file: cat.png"),
        issue("required_input_missing", "Required input is missing", "upload")
      )
    }
    const fromError = ComfyError.validationIssues(rejected(report))
    assert.deepStrictEqual(
      Array.map(fromError, ({ classType, nodeId, type }) => [nodeId, classType, type]),
      [
        ["3", "KSampler", "value_bigger_than_max"],
        ["10", "LoadImage", "custom_validation_failed"],
        ["10", "LoadImage", "required_input_missing"]
      ]
    )
    const queued: ComfySchema.Queued = { promptId, queueNumber: 1, nodeErrors: report }
    assert.deepStrictEqual(ComfyError.validationIssues(queued), fromError)
    assert.deepStrictEqual(ComfyError.validationIssues(queuedWhole), [])
    assert.deepStrictEqual(ComfyError.validationIssues(PromptState.cases.Queued.make(queued)), fromError)
  })
})

describe("missingInputFiles", () => {
  it("reads the file a file-loading node's own check could not find, whatever its kind", () => {
    const error = rejected({
      "10": node("LoadImage", invalidFile("image", "Invalid image file: cat.png")),
      "11": node("LoadImageOutput", invalidFile("image", "Invalid image file: ComfyUI_00001_.png [output]")),
      "12": node("LoadVideo", invalidFile("file", "Invalid video file: clips/walk.mp4")),
      "13": node("LoadAudio", invalidFile("audio", "Invalid audio file: voice.flac")),
      "14": node("LoadLatent", invalidFile("latent", "Invalid latent file: start.latent"))
    })
    assert.deepStrictEqual(ComfyError.missingInputFiles(error), [
      { nodeId: "10", classType: "LoadImage", inputName: "image", file: "cat.png" },
      { nodeId: "11", classType: "LoadImageOutput", inputName: "image", file: "ComfyUI_00001_.png [output]" },
      { nodeId: "12", classType: "LoadVideo", inputName: "file", file: "clips/walk.mp4" },
      { nodeId: "13", classType: "LoadAudio", inputName: "audio", file: "voice.flac" },
      { nodeId: "14", classType: "LoadLatent", inputName: "latent", file: "start.latent" }
    ])
    assert.isTrue(ComfyError.isMissingInputFile(error))
  })

  it("lists a file once, and leaves out the input when every input reported it", () => {
    // `Load3D` checks with `**kwargs`, so ComfyUI reports its reason under
    // every input; a node run over a list reports it once per item.
    const reason = "Invalid 3D model file: 3d/toy.glb"
    const error = rejected({
      "7": node(
        "Load3D",
        ...Array.map(["model_file", "image", "width", "height"], (input) => invalidFile(input, reason))
      ),
      "8": node(
        "LoadImage",
        invalidFile("image", "Invalid image file: a.png"),
        invalidFile("image", "Invalid image file: a.png")
      ),
      // A check that took no input says its reason alone.
      "9": node(
        "CustomLoader",
        issue("custom_validation_failed", "Custom validation failed for node", "Invalid mesh file: x.obj")
      )
    })
    assert.deepStrictEqual(ComfyError.missingInputFiles(error), [
      { nodeId: "7", classType: "Load3D", file: "3d/toy.glb" },
      { nodeId: "8", classType: "LoadImage", inputName: "image", file: "a.png" },
      { nodeId: "9", classType: "CustomLoader", file: "x.obj" }
    ])
  })

  it("reads a value not among the choices of an input that uploads, when ComfyUI sent the input", () => {
    const error = rejected({
      "4": node("CustomImageLoader", notInList("picture", "cat.png", [["a.png", "b.png"], { image_upload: true }])),
      "5": node("CustomAudioLoader", notInList("clip", "a.wav", ["COMBO", { options: ["b.wav"], audio_upload: true }])),
      // Over 20 choices: ComfyUI sends no definition, so whether it uploads is unknown.
      "6": node("CustomVideoLoader", notInList("video", "walk.mp4", null)),
      // A choice that is not a file.
      "7": node("KSampler", notInList("scheduler", "karas", [["normal", "karras"], {}]))
    })
    assert.deepStrictEqual(ComfyError.missingInputFiles(error), [
      { nodeId: "4", classType: "CustomImageLoader", inputName: "picture", file: "cat.png" },
      { nodeId: "5", classType: "CustomAudioLoader", inputName: "clip", file: "a.wav" }
    ])
  })

  it("finds nothing in other issues, or a report without one", () => {
    const error = rejected({
      "3": node(
        "LoadImage",
        invalidFile("image", "Image is too small"),
        issue("exception_during_validation", "Exception when validating node", "Invalid image file: cat.png")
      )
    })
    assert.deepStrictEqual(ComfyError.missingInputFiles(error), [])
    assert.isFalse(ComfyError.isMissingInputFile(error))
    assert.isFalse(ComfyError.isMissingInputFile(queuedWhole))
  })
})

describe("missingNodeClasses", () => {
  it("names the class ComfyUI lacks, and none for a node that names no class", () => {
    const missing = rejected(
      {},
      {
        errorType: "missing_node_type",
        details: "Node ID '#7'",
        extraInfo: { nodeId: "7", classType: "UltimateSDUpscale" }
      }
    )
    assert.deepStrictEqual(ComfyError.missingNodeClasses(missing), [{ nodeId: "7", classType: "UltimateSDUpscale" }])
    assert.isTrue(ComfyError.isMissingNodeClass(missing))

    // ComfyUI sends `class_type: null` for a node without one.
    const classless = rejected({}, { errorType: "missing_node_type", extraInfo: { nodeId: "2" } })
    assert.deepStrictEqual(ComfyError.missingNodeClasses(classless), [])
    assert.isTrue(ComfyError.isMissingNodeClass(classless))

    const other = rejected({}, { errorType: "prompt_no_outputs" })
    assert.deepStrictEqual(ComfyError.missingNodeClasses(other), [])
    assert.isFalse(ComfyError.isMissingNodeClass(other))
  })
})

describe("invalidChoices", () => {
  it("gives each value not among its input's choices, with the choices when ComfyUI sent them", () => {
    const error = rejected({
      "3": node(
        "KSampler",
        notInList("scheduler", "karas", [["normal", "karras"], {}]),
        issue("value_bigger_than_max", "Value 200 bigger than max of 100", "cfg", { inputName: "cfg" })
      ),
      "4": node("CheckpointLoaderSimple", notInList("ckpt_name", "sd15.ckpt", null)),
      "5": node("Tagger", notInList("tags", ["cat", "hat"], ["COMBO", { options: ["cat", "dog"], multiselect: true }])),
      // No input to name.
      "6": node("Odd", issue("value_not_in_list", "Value not in list", "x"))
    })
    assert.deepStrictEqual(ComfyError.invalidChoices(error), [
      { nodeId: "3", classType: "KSampler", inputName: "scheduler", value: "karas", choices: ["normal", "karras"] },
      { nodeId: "4", classType: "CheckpointLoaderSimple", inputName: "ckpt_name", value: "sd15.ckpt" },
      { nodeId: "5", classType: "Tagger", inputName: "tags", value: ["cat", "hat"], choices: ["cat", "dog"] }
    ])
  })
})

describe("isOutOfMemory", () => {
  it("reads PyTorch's and Python's out-of-memory errors, and the ones that say so", () => {
    for (const [type, message] of [
      ["torch.OutOfMemoryError", "CUDA out of memory. Tried to allocate 2.00 GiB"],
      ["torch.OutOfMemoryError", "XPU out of memory. Tried to allocate 1.00 GiB"],
      ["torch.cuda.OutOfMemoryError", "CUDA out of memory."],
      ["MemoryError", ""],
      ["RuntimeError", "MPS backend out of memory (MPS allocated: 18.13 GB)"],
      ["torch.AcceleratorError", "CUDA error: out of memory"],
      // ComfyUI's memory manager, as ComfyUI 0.48.0 reports it.
      ["RuntimeError", "VRAM grow failed: 1073741824 bytes\n"],
      [undefined, "Allocation failed.\nThis error means you ran out of memory on your GPU.\n\nTIPS: ..."]
    ] as const) {
      assert.isTrue(ComfyError.isOutOfMemory(failed(type, message)), `${type}: ${message}`)
    }
    assert.isFalse(ComfyError.isOutOfMemory(failed("ValueError", "bad value")))
    assert.isFalse(ComfyError.isOutOfMemory(failed("RuntimeError", "VRAM destroy failed: device context unavailable")))
    assert.isFalse(ComfyError.isOutOfMemory(failed(undefined, "ComfyUI reported the prompt as failed")))
    // A job's error and a snapshot's failure read the same way.
    assert.isTrue(
      ComfyError.isOutOfMemory({ nodeId: "3", classType: "KSampler", exceptionType: "MemoryError", message: "" })
    )
  })
})

describe("formatValidationError", () => {
  it("writes a line per issue, without the input's name repeated from ComfyUI's details", () => {
    const error = rejected(
      {
        "3": node(
          "KSampler",
          issue("invalid_input_type", "Failed to convert an input value to a INT value", "seed, abc, invalid literal", {
            inputName: "seed"
          }),
          issue("required_input_missing", "Required input is missing", "model", { inputName: "model" })
        ),
        // The class a custom node's odd entry left out, and an entry with no issue read.
        "5": node("", invalidFile("image", "Invalid image file: cat.png")),
        "6": node("SaveImage"),
        "7": node("PreviewAny", issue("custom_validation_failed", "Custom validation failed for node", "too big"))
      },
      { details: "Failed to convert ...\nRequired input is missing: model" }
    )
    assert.deepStrictEqual(String.split(ComfyError.formatValidationError(error), "\n"), [
      "Prompt outputs failed validation",
      "  Node 3 (KSampler)'s seed: Failed to convert an input value to a INT value: abc, invalid literal",
      "  Node 3 (KSampler)'s model: Required input is missing",
      "  Node 5's image: Custom validation failed for node: Invalid image file: cat.png",
      "  Node 6 (SaveImage): failed validation",
      "  Node 7 (PreviewAny): Custom validation failed for node: too big"
    ])
  })

  it("adds ComfyUI's details to its message when it reports no node", () => {
    const invalidId = new ComfyError.PromptValidationError({
      message: "prompt_id must be a valid UUID",
      errorType: "invalid_prompt_id",
      details: "omit it to let the server generate one",
      nodeErrors: {}
    })
    assert.strictEqual(
      ComfyError.formatValidationError(invalidId),
      "prompt_id must be a valid UUID (omit it to let the server generate one)"
    )
    assert.strictEqual(ComfyError.formatValidationError(rejected({})), "Prompt outputs failed validation")
  })
})

const answered = (status: number) => new ComfyError.ErrorStatus({ status, message: "no" })

describe("isTransient", () => {
  const cases: ReadonlyArray<readonly [what: string, reason: ComfyError.ComfyRequestError["reason"], passes: boolean]> =
    [
      ["nothing answered", new ComfyError.ComfyUnreachable({}), true],
      ["408, a request that took too long", answered(408), true],
      ["429, too many calls", answered(429), true],
      ["500, a failure of ComfyUI's own", answered(500), true],
      ["503, too busy", answered(503), true],
      ["400, a request ComfyUI cannot read", answered(400), false],
      ["401, a wrong token", answered(401), false],
      ["404, nothing there", answered(404), false],
      ["501, nothing ComfyUI does", answered(501), false],
      ["an answer that cannot be read", new ComfyError.InvalidAnswer({ status: 200, message: "bad json" }), false]
    ]
  it.each(cases)("%s", (_, reason, passes) => {
    assert.strictEqual(ComfyError.isTransient(new ComfyError.ComfyRequestError({ reason })), passes)
  })
  it("no error but a failed request", () => {
    assert.isFalse(ComfyError.isTransient(new ComfyError.PromptNotFound({ promptId })))
  })
})
