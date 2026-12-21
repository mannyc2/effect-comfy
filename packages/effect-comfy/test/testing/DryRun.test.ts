/**
 * `DryRun` against the sample node classes and those of each recorded
 * ComfyUI: a workflow that passes runs to made-up outputs, one ComfyUI
 * refuses fails as ComfyUI refused it, uploads stay to be loaded, and every
 * call is kept.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option, Predicate, Record, Result, Schema, Stream, String } from "effect"
import { ComfyClient, ComfyError, ComfySchema } from "../../src/index.ts"
import * as Wire from "../../src/internal/wire.ts"
import { DryRun, FakeComfy, Samples } from "../../src/testing/index.ts"
import { type ApiWorkflow, NodeSpec } from "../../src/workflow/index.ts"
import * as Recording from "../recorded/Recording.ts"

const decodeObjectInfo = Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)

// The samples' classes, with ComfyUI's `PreviewImage`, which shows images
// from the temp folder.
const withPreview = Effect.map(
  Effect.orDie(decodeObjectInfo(Samples.objectInfo)),
  (objectInfo): NodeSpec.ObjectInfo => ({
    ...objectInfo,
    PreviewImage: {
      name: "PreviewImage",
      output_node: true,
      input: { required: { images: ["IMAGE", {}] } },
      output: []
    }
  })
)

// The inputs of `Samples.txt2img`'s KSampler.
const samplerInputs = {
  seed: 156680208700286,
  steps: 20,
  cfg: 8,
  sampler_name: "euler",
  scheduler: "normal",
  denoise: 1,
  model: ["4", 0],
  positive: ["6", 0],
  negative: ["7", 0],
  latent_image: ["5", 0]
}

const node = (classType: string, inputs: Readonly<Record<string, unknown>>) => ({ class_type: classType, inputs })

// `Samples.txt2img` with node `id` changed.
const changed = (
  id: string,
  classType: string,
  inputs: Readonly<Record<string, unknown>>
): ApiWorkflow.ApiWorkflow => ({
  ...Samples.txt2img,
  [id]: node(classType, inputs)
})

const run = (workflow: ApiWorkflow.ApiWorkflow, outputs?: ReadonlyArray<string>) =>
  Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
    Stream.runCollect(comfy("Run", { workflow, ...(outputs === undefined ? {} : { outputs }) }))
  )

const outputsOf = (events: ReadonlyArray<ComfySchema.RunEvent>) =>
  Option.match(
    Array.findFirst(events, (event) => ComfySchema.RunEvent.guards.Succeeded(event)),
    {
      onNone: () => ({}),
      onSome: (succeeded) => succeeded.outputs
    }
  )

// What `QueuePrompt` refuses `workflow` with.
const refusal = (workflow: ApiWorkflow.ApiWorkflow, outputs?: ReadonlyArray<string>) =>
  Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
    comfy("QueuePrompt", { workflow, ...(outputs === undefined ? {} : { outputs }) }).pipe(
      Effect.flatMap((queued) => Effect.die(`queued ${queued.promptId}`)),
      Effect.catchTag("PromptValidationError", (error) => Effect.succeed(error))
    )
  )

const issuesOf = (error: ComfyError.PromptValidationError) =>
  Array.map(ComfyError.validationIssues(error), ({ classType, extraInfo, message, nodeId, type }) => ({
    nodeId,
    classType,
    type,
    message,
    inputName: extraInfo.inputName
  }))

const sampleDryRun = Layer.unwrap(
  Effect.map(withPreview, (objectInfo) =>
    DryRun.layer({ objectInfo, models: { checkpoints: ["v1-5-pruned-emaonly.safetensors"] } })
  )
)

layer(sampleDryRun, { buildPerTest: true })("DryRun of the sample classes", (it) => {
  it.effect("runs a workflow that passes to its outputs, every node in turn, with a PNG for its image", () =>
    Effect.gen(function* () {
      const events = yield* run(Samples.txt2img)
      assert.isTrue(Option.exists(Array.head(events), (event) => ComfySchema.RunEvent.guards.Queued(event)))
      assert.isTrue(Option.exists(Array.last(events), (event) => ComfySchema.RunEvent.guards.Succeeded(event)))
      assert.deepStrictEqual(
        Array.filterMap(events, (event) =>
          ComfySchema.RunEvent.guards.Executing(event) ? Result.succeed(event.node) : Result.failVoid
        ),
        ["4", "6", "7", "5", "3", "8", "9"]
      )
      const image = { filename: "ComfyUI_00001_.png", subfolder: "", type: "output" } as const
      assert.deepStrictEqual(outputsOf(events), { "9": { images: [image] } })
      const comfy = yield* ComfyClient.ComfyClient
      const bytes = yield* comfy("GetImage", image)
      assert.deepStrictEqual(Array.fromIterable(bytes.subarray(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      assert.deepStrictEqual(bytes, FakeComfy.imageBytes)

      // The next run saves the next file, as ComfyUI counts them.
      assert.deepStrictEqual(outputsOf(yield* run(Samples.txt2img)), {
        "9": { images: [{ ...image, filename: "ComfyUI_00002_.png" }] }
      })
    })
  )

  it.effect("names a saved image by its prefix and folder, and a shown one in the temp folder", () =>
    Effect.gen(function* () {
      const saved = outputsOf(
        yield* run(changed("9", "SaveImage", { images: ["8", 0], filename_prefix: "cats/tabby" }))
      )
      assert.deepStrictEqual(saved, {
        "9": { images: [{ filename: "tabby_00001_.png", subfolder: "cats", type: "output" }] }
      })

      const shown = outputsOf(yield* run(changed("9", "PreviewImage", { images: ["8", 0] })))
      const images = ComfySchema.imagesOf(shown)
      assert.strictEqual(images.length, 1)
      assert.strictEqual(images[0]?.type, "temp")
      assert.match(images[0]?.filename ?? "", /^ComfyUI_temp_[a-z]{5}_00001_\.png$/)
      const comfy = yield* ComfyClient.ComfyClient
      assert.deepStrictEqual(yield* comfy("GetImage", images[0] ?? FakeComfy.outputImage), FakeComfy.imageBytes)
    })
  )

  it.effect("runs the output nodes a request names, and gives outputs only to them", () =>
    Effect.gen(function* () {
      const both = {
        ...Samples.txt2img,
        "10": node("SaveImage", { images: ["8", 0], filename_prefix: "second" })
      }
      assert.deepStrictEqual(Record.keys(outputsOf(yield* run(both))), ["9", "10"])
      assert.deepStrictEqual(Record.keys(outputsOf(yield* run(both, ["10"]))), ["10"])
    })
  )

  it.effect("refuses a workflow with a value out of range as ComfyUI does", () =>
    Effect.gen(function* () {
      const error = yield* refusal(changed("5", "EmptyLatentImage", { width: 0, height: 512, batch_size: 1 }))
      assert.strictEqual(error.errorType, "prompt_outputs_failed_validation")
      assert.strictEqual(error.message, "Prompt outputs failed validation")
      assert.strictEqual(error.details, undefined)
      assert.deepStrictEqual(Record.keys(error.nodeErrors), ["5"])
      assert.deepStrictEqual(error.nodeErrors["5"]?.dependentOutputs, ["9"])
      assert.deepStrictEqual(error.nodeErrors["5"]?.errors, [
        {
          type: "value_smaller_than_min",
          message: "Value 0 smaller than min of 16",
          details: "width",
          extraInfo: {
            inputName: "width",
            inputConfig: ["INT", { default: 512, min: 16, max: 16384, step: 8 }],
            receivedValue: 0
          }
        }
      ])
      const comfy = yield* ComfyClient.ComfyClient
      assert.deepStrictEqual(yield* comfy("GetQueue", undefined), { running: [], pending: [] })
    })
  )

  it.effect("refuses what ComfyUI refuses before it checks a node", () =>
    Effect.gen(function* () {
      const unknown = yield* refusal({ ...Samples.txt2img, "10": node("NoSuchNode", {}) })
      assert.strictEqual(unknown.errorType, "missing_node_type")
      assert.strictEqual(unknown.message, "Node 'NoSuchNode' not found. The custom node may not be installed.")
      assert.strictEqual(unknown.details, "Node ID '#10'")
      assert.deepStrictEqual(unknown.extraInfo, { nodeId: "10", classType: "NoSuchNode", nodeTitle: "NoSuchNode" })

      const untitled = yield* refusal({ ...Samples.txt2img, "10": { inputs: {}, _meta: { title: "Mine" } } })
      assert.strictEqual(
        untitled.message,
        "Node 'Mine' has no class_type. The workflow may be corrupted or a custom node is missing."
      )

      const noOutput = yield* refusal(Record.remove(Samples.txt2img, "9"))
      assert.strictEqual(noOutput.errorType, "prompt_no_outputs")
      assert.strictEqual(noOutput.message, "Prompt has no outputs")
      assert.deepStrictEqual(noOutput.nodeErrors, {})

      // Named outputs that are no output nodes leave none to run.
      const notOutputs = yield* refusal(Samples.txt2img, ["3"])
      assert.strictEqual(notOutputs.errorType, "prompt_no_outputs")
    })
  )

  it.effect("reports each problem of a node as the issue ComfyUI raises for it", () =>
    Effect.gen(function* () {
      const error = yield* refusal({
        ...Samples.txt2img,
        "3": node("KSampler", {
          ...samplerInputs,
          seed: 1.5,
          sampler_name: "nope",
          cfg: "high",
          latent_image: ["4", 0]
        }),
        "4": node("CheckpointLoaderSimple", { ckpt_name: "missing.safetensors" }),
        "6": node("CLIPTextEncode", { clip: ["4", 1] }),
        "7": node("CLIPTextEncode", { text: "blurry", clip: ["4", 1, 2] })
      })
      // JSON objects keep keys that are whole numbers in their order.
      assert.deepStrictEqual(issuesOf(error), [
        {
          nodeId: "3",
          classType: "KSampler",
          type: "invalid_input_type",
          message: "Failed to convert an input value to a INT value",
          inputName: "seed"
        },
        {
          nodeId: "3",
          classType: "KSampler",
          type: "invalid_input_type",
          message: "Failed to convert an input value to a FLOAT value",
          inputName: "cfg"
        },
        {
          nodeId: "3",
          classType: "KSampler",
          type: "value_not_in_list",
          message: "Value not in list",
          inputName: "sampler_name"
        },
        {
          nodeId: "3",
          classType: "KSampler",
          type: "return_type_mismatch",
          message: "Return type mismatch between linked nodes",
          inputName: "latent_image"
        },
        {
          nodeId: "4",
          classType: "CheckpointLoaderSimple",
          type: "value_not_in_list",
          message: "Value not in list",
          inputName: "ckpt_name"
        },
        {
          nodeId: "6",
          classType: "CLIPTextEncode",
          type: "required_input_missing",
          message: "Required input is missing",
          inputName: "text"
        },
        {
          nodeId: "7",
          classType: "CLIPTextEncode",
          type: "bad_linked_input",
          message: "Bad linked input, must be a length-2 list of [node_id, slot_index]",
          inputName: "clip"
        }
      ])
      const notInList = Array.findFirst(ComfyError.validationIssues(error), ({ nodeId }) => nodeId === "4")
      assert.strictEqual(
        Option.getOrUndefined(notInList)?.details,
        "ckpt_name: 'missing.safetensors' not in ['sd_xl_base_1.0.safetensors', 'v1-5-pruned-emaonly.safetensors']"
      )
      assert.deepStrictEqual(
        Array.map(ComfyError.invalidChoices(error), ({ inputName }) => inputName),
        ["sampler_name", "ckpt_name"]
      )
      const mismatch = Array.findFirst(
        ComfyError.validationIssues(error),
        ({ type }) => type === "return_type_mismatch"
      )
      assert.strictEqual(
        Option.getOrUndefined(mismatch)?.details,
        "latent_image, received_type(MODEL) mismatch input_type(LATENT)"
      )
    })
  )

  it.effect("reports a link ComfyUI cannot follow as the exception it raises, and a cycle", () =>
    Effect.gen(function* () {
      const dangling = yield* refusal(changed("9", "SaveImage", { images: ["99", 0], filename_prefix: "x" }))
      assert.strictEqual(dangling.details, "Exception when validating node: '99'")
      assert.deepStrictEqual(dangling.nodeErrors["9"]?.errors[0]?.extraInfo, {
        exceptionType: "KeyError",
        traceback: []
      })

      // Below the output node, the node that links to it reports it.
      const inner = yield* refusal(changed("8", "VAEDecode", { samples: ["3", 0], vae: ["4", 7] }))
      assert.deepStrictEqual(issuesOf(inner), [
        {
          nodeId: "8",
          classType: "VAEDecode",
          type: "exception_during_inner_validation",
          message: "Exception when validating inner node",
          inputName: "images"
        }
      ])
      assert.strictEqual(inner.nodeErrors["8"]?.errors[0]?.details, "tuple index out of range")
      assert.strictEqual(inner.details, undefined)

      const cycle = yield* refusal(changed("3", "KSampler", { ...samplerInputs, latent_image: ["3", 0] }))
      assert.deepStrictEqual(issuesOf(cycle), [
        {
          nodeId: "3",
          classType: "KSampler",
          type: "dependency_cycle",
          message: "Dependency cycle detected",
          inputName: undefined
        }
      ])
      assert.strictEqual(cycle.nodeErrors["3"]?.errors[0]?.details, "3 (KSampler) -> 3 (KSampler)")
    })
  )

  it.effect("loads the files the server's loaders offer and the ones uploaded, and refuses one that is not there", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const dryRun = yield* DryRun.DryRun
      assert.deepStrictEqual(Record.keys(outputsOf(yield* run(Samples.upscale))), ["3", "4"])

      const photo = new Uint8Array(FakeComfy.imageBytes)
      const uploaded = yield* comfy("UploadImage", { image: photo, filename: "photo.png" })
      assert.deepStrictEqual(uploaded, { filename: "photo.png", subfolder: "", type: "input" })
      assert.deepStrictEqual(yield* dryRun.uploads, [{ file: uploaded, bytes: photo }])
      assert.deepStrictEqual(yield* comfy("GetImage", uploaded), photo)
      const withPhoto = { ...Samples.upscale, "1": node("LoadImage", { image: "photo.png" }) }
      assert.deepStrictEqual(Record.keys(outputsOf(yield* run(withPhoto))), ["3", "4"])

      const missing = yield* refusal({ ...Samples.upscale, "1": node("LoadImage", { image: "gone.png" }) })
      assert.deepStrictEqual(
        Array.map(ComfyError.missingInputFiles(missing), ({ file }) => file),
        ["gone.png"]
      )
    })
  )

  it.effect("keeps every call and the workflows it queued", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const dryRun = yield* DryRun.DryRun
      yield* comfy("ListModels", { folder: "checkpoints" })
      const broken = changed("5", "EmptyLatentImage", { width: 0, height: 512, batch_size: 1 })
      yield* refusal(broken)
      const queued = yield* comfy("QueuePrompt", { workflow: Samples.txt2img })
      const calls = yield* dryRun.calls
      assert.deepStrictEqual(
        Array.map(calls, ({ end: { _tag: tag }, procedure }) => [procedure, tag]),
        [
          ["ListModels", "Succeeded"],
          ["QueuePrompt", "Failed"],
          ["QueuePrompt", "Succeeded"]
        ]
      )
      assert.deepStrictEqual(calls[0]?.payload, { folder: "checkpoints" })
      assert.deepStrictEqual<unknown>(calls[1]?.payload, { workflow: broken })
      assert.strictEqual(Predicate.hasProperty(calls[2]?.end, "value"), true)
      assert.deepStrictEqual(yield* dryRun.queued, [Samples.txt2img])
      assert.strictEqual(String.isNonEmpty(queued.promptId), true)
    })
  )
})

layer(DryRun.layerFromClient.pipe(Layer.provideMerge(FakeComfy.layerClient)), { buildPerTest: true })(
  "DryRun of a server",
  (it) => {
    it.effect("reads the server's classes, models and stats once, and runs nothing on it", () =>
      Effect.gen(function* () {
        const comfy = yield* ComfyClient.ComfyClient
        const fake = yield* FakeComfy.Fake
        assert.deepStrictEqual(yield* comfy("ListModels", { folder: "checkpoints" }), [
          "sd_xl_base_1.0.safetensors",
          "v1-5-pruned-emaonly.safetensors"
        ])
        assert.deepStrictEqual(Record.keys(yield* comfy("GetObjectInfo", {})), Record.keys(Samples.objectInfo))
        assert.strictEqual((yield* comfy("GetSystemStats", undefined)).system.python_version, "3.12.9")
        assert.deepStrictEqual(Record.keys(outputsOf(yield* run(Samples.txt2img))), ["9"])
        // The server itself queued nothing.
        assert.deepStrictEqual(yield* fake.submittedWorkflows, [])
      })
    )
  }
)

// -----------------------------------------------------------------------------
// Against recorded ComfyUIs
// -----------------------------------------------------------------------------

const decodeRejected = Schema.decodeUnknownEffect(Wire.PromptRejected)
const decodePrompt = Schema.decodeUnknownEffect(Schema.Struct({ prompt: Schema.Record(Schema.String, Schema.Unknown) }))

// A refusal as plain data, without tracebacks, which the dry run does not
// have, and without the issues of the input `ignored`.
const viewOf = (error: ComfyError.PromptValidationError, ignored?: string): unknown =>
  withoutTracebacks({
    message: error.message,
    errorType: error.errorType,
    details: error.details,
    extraInfo: error.extraInfo,
    nodeErrors: Record.map(error.nodeErrors, (report) => ({
      ...report,
      errors: Array.filter(report.errors, (issue) => issue.extraInfo.inputName !== ignored)
    }))
  })

const jsonOf = (body: Recording.Body | undefined): unknown =>
  body !== undefined && Recording.Body.guards.Json(body) ? body.value : undefined

const withoutTracebacks = (value: unknown): unknown =>
  Array.isArray(value)
    ? Array.map(value, (item) => withoutTracebacks(item))
    : Predicate.isObject(value)
      ? Record.map(
          Record.filter(value, (_, key) => key !== "traceback"),
          (item) => withoutTracebacks(item)
        )
      : value

for (const version of Recording.recorded) {
  layer(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer)))(
    `DryRun of ComfyUI ${version}'s classes`,
    (it) => {
      // It reads a whole ComfyUI's classes, which takes seconds on a busy machine.
      it.effect(
        "refuses each prompt ComfyUI refused, with the report ComfyUI gave",
        () =>
          Effect.gen(function* () {
            const recording = yield* Recording.Recording
            // One dry run for every refusal: a refused prompt changes nothing in it.
            const dryRun = yield* Layer.build(
              DryRun.layer({ objectInfo: yield* decodeObjectInfo(yield* recording.objectInfo) })
            )
            const refusals = Array.filter(
              recording.http,
              ({ request, response }) =>
                request.method === "POST" && request.url === "/prompt" && response.status === 400
            )
            assert.isAbove(refusals.length, 3)
            yield* Effect.forEach(refusals, ({ name, request, response }) =>
              Effect.gen(function* () {
                const sent = jsonOf(request.body)
                const answered = jsonOf(response.body)
                assert.isTrue(sent !== undefined && answered !== undefined, `${name}: not JSON`)
                const expected = Wire.toRejection(yield* decodeRejected(answered), true)
                const { prompt } = yield* decodePrompt(sent)
                const error = yield* Effect.provideContext(refusal(prompt), dryRun)
                // The library's check also reports a DynamicCombo option that
                // is none of its options, which ComfyUI leaves unexpanded
                // without a word (`source_stats: "nope"`).
                const ignored =
                  name === "reject values out of range or not among the choices" ? "source_stats" : undefined
                assert.deepStrictEqual(viewOf(error, ignored), viewOf(expected), name)
              })
            )
          }).pipe(Effect.scoped),
        { timeout: 60_000 }
      )
    }
  )
}
