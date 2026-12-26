/** The files that ComfyUI's loaders check for before a prompt is queued (`VALIDATE_INPUTS`). */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Record, Schema } from "effect"
import { ComfyClient, ComfyError, ComfySchema } from "../../../src/index.ts"
import { FakeComfy } from "../../../src/testing/index.ts"
import { load, loadAndSave, node, save } from "../nodes.ts"
import { type Answer, ask, post } from "./routes.ts"

// What a loader's failed check gives in ComfyUI's report, for the outputs that need it.
const failed = (classType: string, details: string, outputs: ReadonlyArray<string>, input = "image") => ({
  errors: [
    {
      type: "custom_validation_failed",
      message: "Custom validation failed for node",
      details: `${input} - ${details}`,
      extra_info: { input_name: input }
    }
  ],
  dependent_outputs: outputs,
  class_type: classType
})

const lacks = (image: string, outputs: ReadonlyArray<string>) =>
  failed("LoadImage", `Invalid image file: ${image}`, outputs)

const decodeReport = Schema.decodeUnknownEffect(
  Schema.Struct({ node_errors: Schema.Record(Schema.String, Schema.Unknown) })
)

// Two edits in one prompt: the first's image is missing.
const twoEdits = { "1": load("gone.png"), "2": save("1"), "5": load("cat.png"), "6": save("5") }

layer(FakeComfy.layerClient)("A prompt whose file is missing", (it) => {
  it.effect.each<
    readonly [what: string, body: Readonly<Record<string, unknown>>, status: number, report: Record<string, unknown>]
  >([
    [
      "is refused when each output needs one",
      {
        prompt: {
          "1": load("gone.png"),
          "2": save("1"),
          "3": node("LoadImageMask", { image: "mask.png", channel: "alpha" }),
          "4": save("3")
        }
      },
      400,
      // As in ComfyUI, an output that fails is added to every node checked so
      // far that failed, not only to those it loads.
      { "1": lacks("gone.png", ["2", "4"]), "3": failed("LoadImageMask", "Invalid image file: mask.png", ["4"]) }
    ],
    [
      "is queued when an output does without, with the report",
      { prompt: twoEdits },
      200,
      { "1": lacks("gone.png", ["2"]) }
    ],
    [
      "is refused when only the output that needs it is asked for",
      { prompt: twoEdits, partial_execution_targets: ["2"] },
      400,
      { "1": lacks("gone.png", ["2"]) }
    ],
    ["is queued when only the other is", { prompt: twoEdits, partial_execution_targets: ["6"] }, 200, {}],
    ["is queued when no output needs it", { prompt: { "1": load("gone.png"), "2": save("0") } }, 200, {}],
    // ComfyUI refuses a prompt with no output for that reason, and the fake queues it.
    ["is queued when it has no output", { prompt: { "1": load("gone.png") } }, 200, {}]
  ])("%s", ([, body, status, report]) =>
    Effect.gen(function* () {
      const [answered, answer] = yield* ask(post("/prompt", body))
      assert.deepStrictEqual([answered, (yield* decodeReport(answer)).node_errors], [status, report])
    })
  )

  it.effect("is refused with ComfyUI's own answer, and not queued", () =>
    Effect.gen(function* () {
      const queued = (yield* FakeComfy.Fake).submittedWorkflows
      const before = yield* queued
      const answer: Answer = [
        400,
        {
          error: {
            type: "prompt_outputs_failed_validation",
            message: "Prompt outputs failed validation",
            // The issues of the outputs themselves, and a `SaveImage` has none.
            details: "",
            extra_info: {}
          },
          node_errors: { "1": lacks("gone.png", ["2"]) }
        }
      ]
      assert.deepStrictEqual(yield* ask(post("/prompt", { prompt: loadAndSave("gone.png") })), answer)
      assert.deepStrictEqual(yield* queued, before)
    })
  )

  it.effect.each<readonly [classType: string, input: string, file: string, details: string]>([
    ["LoadImage", "image", "a.png", "Invalid image file: a.png"],
    ["LoadAudio", "audio", "a.wav", "Invalid audio file: a.wav"],
    ["LoadVideo", "file", "a.mp4", "Invalid video file: a.mp4"],
    ["LoadLatent", "latent", "a.latent", "Invalid latent file: a.latent"],
    ["Load3D", "model_file", "3d/a.glb", "Invalid 3D model file: 3d/a.glb"]
  ])("is refused for %s's own reason", ([classType, input, file, details]) =>
    Effect.gen(function* () {
      const prompt = { "1": node(classType, { [input]: file }), "2": save("1") }
      const [, answer] = yield* ask(post("/prompt", { prompt }))
      assert.deepStrictEqual((yield* decodeReport(answer)).node_errors, {
        "1": failed(classType, details, ["2"], input)
      })
    })
  )
})

layer(FakeComfy.layerClient)("A file named", (it) => {
  // As ComfyUI's `exists_annotated_filepath` finds it.
  it.effect.each<readonly [file: string, isThere: boolean]>([
    ["cat.png", true],
    ["pets/../cat.png", true],
    // Out of the input folder and back in.
    ["../input/cat.png", true],
    [`${FakeComfy.outputImage.filename} [output]`, true],
    ["cat.png [output]", false],
    ["../input/cat.png [output]", false],
    ["/ComfyUI/input/cat.png [output]", false],
    // The input folder itself.
    ["", true]
  ])("%s is there: %s", ([file, isThere]) =>
    Effect.gen(function* () {
      const [status] = yield* ask(post("/prompt", { prompt: loadAndSave(file) }))
      assert.strictEqual(status === 200, isThere)
    })
  )

  it.effect("none is no 3D model, so it is not missing", () =>
    Effect.gen(function* () {
      const prompt = { "1": node("Load3D", { model_file: "none" }), "2": save("1") }
      assert.deepInclude((yield* ask(post("/prompt", { prompt })))[1], { node_errors: {} })
    })
  )
})

layer(FakeComfy.layerClient, { buildPerTest: true })("A client whose workflow names a missing file", (it) => {
  it.effect("is told which of its outputs were left out", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const { nodeErrors, promptId } = yield* comfy("QueuePrompt", { workflow: twoEdits })
      assert.deepStrictEqual(Record.keys(nodeErrors ?? {}), ["1"])
      const outputs = yield* ComfySchema.outputsOf(comfy("Run", { workflow: twoEdits }))
      assert.deepStrictEqual(Record.keys(outputs), ["6"])
      assert.isString(promptId)
    })
  )

  it.effect("can run it again once the file is uploaded again", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const fake = yield* FakeComfy.Fake
      const workflow = loadAndSave("photo.png")
      const run = ComfySchema.outputsOf(comfy("Run", { workflow }))
      const upload = comfy("UploadImage", { image: FakeComfy.imageBytes, filename: "photo.png" })
      yield* Effect.andThen(upload, run)
      yield* fake.clearUploads
      const refused = yield* Effect.flip(run)
      assert.instanceOf(refused, ComfyError.PromptValidationError)
      assert.deepStrictEqual(ComfyError.missingInputFiles(refused), [
        { nodeId: "1", classType: "LoadImage", inputName: "image", file: "photo.png" }
      ])
      yield* Effect.andThen(upload, run)
      assert.deepStrictEqual(
        yield* fake.submittedWorkflows,
        Array.makeBy(2, () => workflow)
      )
    })
  )
})
