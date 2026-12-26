/** The workflows a dry run refuses, with the report ComfyUI gives: for the samples' classes, and as each recorded ComfyUI did. */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Predicate, Record, Schema } from "effect"
import { ComfyClient, ComfyError } from "../../../src/index.ts"
import * as Wire from "../../../src/internal/wire.ts"
import { DryRun, Samples } from "../../../src/testing/index.ts"
import * as Recording from "../../recorded/Recording.ts"
import { node } from "../nodes.ts"
import { type Request, changed, decodeObjectInfo, refusal, sampleDryRun } from "./workflows.ts"

const { txt2img } = Samples

// The inputs of the samples' KSampler.
const samplerInputs = {
  seed: 1,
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

const vaeAt = (slot: unknown) => changed("8", node("VAEDecode", { samples: ["3", 0], vae: ["4", slot] }))

layer(sampleDryRun)("A dry run refuses", (it) => {
  it.effect.each<
    readonly [
      what: string,
      request: Request,
      report: Pick<ComfyError.PromptValidationError, "errorType" | "message" | "details">
    ]
  >([
    [
      "a class the server lacks",
      { workflow: { ...txt2img, "10": node("NoSuchNode", {}) } },
      {
        errorType: "missing_node_type",
        message: "Node 'NoSuchNode' not found. The custom node may not be installed.",
        details: "Node ID '#10'"
      }
    ],
    [
      "a node with no class",
      { workflow: { ...txt2img, "10": { inputs: {}, _meta: { title: "Mine" } } } },
      {
        errorType: "missing_node_type",
        message: "Node 'Mine' has no class_type. The workflow may be corrupted or a custom node is missing.",
        details: "Node ID '#10'"
      }
    ],
    [
      "a workflow with no output node",
      { workflow: Record.remove(txt2img, "9") },
      { errorType: "prompt_no_outputs", message: "Prompt has no outputs", details: undefined }
    ],
    [
      "outputs that are no output nodes",
      { workflow: txt2img, outputs: ["3"] },
      { errorType: "prompt_no_outputs", message: "Prompt has no outputs", details: undefined }
    ]
  ])("%s, before it checks a node", ([_what, request, report]) =>
    Effect.gen(function* () {
      const { details, errorType, message, nodeErrors } = yield* refusal(request)
      assert.deepStrictEqual({ errorType, message, details }, report)
      assert.deepStrictEqual(nodeErrors, {})
    })
  )

  // A node of txt2img changed, and the one issue ComfyUI raises for it: at
  // the node, about an input, with these details.
  it.effect.each<
    readonly [
      what: string,
      changedTo: readonly [id: string, to: ReturnType<typeof node>],
      issue: readonly [nodeId: string, type: string, input: string | undefined, details: string]
    ]
  >([
    [
      "a value out of range",
      ["5", node("EmptyLatentImage", { width: 0, height: 512, batch_size: 1 })],
      ["5", "value_smaller_than_min", "width", "width"]
    ],
    [
      "a number that is no whole one",
      ["3", node("KSampler", { ...samplerInputs, seed: 1.5 })],
      ["3", "invalid_input_type", "seed", "seed, 1.5, 1.5 is not a whole number"]
    ],
    [
      "a text for a number",
      ["3", node("KSampler", { ...samplerInputs, cfg: "high" })],
      ["3", "invalid_input_type", "cfg", "cfg, high, 'high' is not a number"]
    ],
    [
      "a choice the server lacks",
      ["4", node("CheckpointLoaderSimple", { ckpt_name: "missing.safetensors" })],
      [
        "4",
        "value_not_in_list",
        "ckpt_name",
        "ckpt_name: 'missing.safetensors' not in ['sd_xl_base_1.0.safetensors', 'v1-5-pruned-emaonly.safetensors']"
      ]
    ],
    [
      "an input left out",
      ["6", node("CLIPTextEncode", { clip: ["4", 1] })],
      ["6", "required_input_missing", "text", "text"]
    ],
    [
      "a link of another type",
      ["3", node("KSampler", { ...samplerInputs, latent_image: ["4", 0] })],
      ["3", "return_type_mismatch", "latent_image", "latent_image, received_type(MODEL) mismatch input_type(LATENT)"]
    ],
    [
      "a link of three parts",
      ["7", node("CLIPTextEncode", { text: "blurry", clip: ["4", 1, 2] })],
      ["7", "bad_linked_input", "clip", "clip"]
    ],
    // ComfyUI itself takes the next three. Its worker ends as it comes to a node that is not there, and the
    // output of one that is takes the list's place.
    [
      "a list that ComfyUI reads as a link to no node",
      ["6", node("CLIPTextEncode", { text: "a cat", clip: { __value__: ["cat", 2] } })],
      ["6", "bad_linked_input", "clip", "clip"]
    ],
    [
      "a list that ComfyUI reads as a link to a node",
      ["6", node("CLIPTextEncode", { text: "a cat", clip: { __value__: ["4", 1] } })],
      ["6", "bad_linked_input", "clip", "clip"]
    ],
    [
      "a link to no node, on an input that the class lacks",
      ["6", node("CLIPTextEncode", { text: "a cat", clip: ["4", 1], extra: ["cat", 2] })],
      ["6", "exception_during_inner_validation", "positive", "'cat'"]
    ],
    [
      "a link to no node, at an output",
      ["9", node("SaveImage", { images: ["99", 0], filename_prefix: "x" })],
      ["9", "exception_during_validation", undefined, "'99'"]
    ],
    [
      "a node linked to itself",
      ["3", node("KSampler", { ...samplerInputs, latent_image: ["3", 0] })],
      ["3", "dependency_cycle", undefined, "3 (KSampler) -> 3 (KSampler)"]
    ]
  ])("%s", ([_what, [id, to], issue]) =>
    Effect.gen(function* () {
      const error = yield* refusal({ workflow: changed(id, to) })
      assert.deepStrictEqual(
        Array.map(ComfyError.validationIssues(error), ({ details, extraInfo, nodeId, type }) => [
          nodeId,
          type,
          extraInfo.inputName,
          details
        ]),
        [issue]
      )
    })
  )

  // `CheckpointLoaderSimple` gives a MODEL, a CLIP and a VAE. Python takes
  // `true` for the second, and raises below the output node, whose input is named.
  it.effect.each<readonly [slot: unknown, details: string]>([
    [true, "vae, received_type(CLIP) mismatch input_type(VAE)"],
    [3, "tuple index out of range"],
    [-999, "tuple index out of range"]
  ])("a link to slot %s, which the node lacks or fills with another type", ([slot, details]) =>
    Effect.gen(function* () {
      const error = yield* refusal({ workflow: vaeAt(slot) })
      assert.deepStrictEqual(
        Array.map(ComfyError.validationIssues(error), (issue) => [issue.nodeId, issue.details]),
        [["8", details]]
      )
    })
  )

  it.effect("several nodes at once, each with what is wrong, and queues nothing", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const workflow = {
        ...txt2img,
        "3": node("KSampler", { ...samplerInputs, seed: 1.5, sampler_name: "nope" }),
        "4": node("CheckpointLoaderSimple", { ckpt_name: "missing.safetensors" }),
        "5": node("EmptyLatentImage", { width: 0, height: 512, batch_size: 1 })
      }
      const error = yield* refusal({ workflow })
      assert.deepStrictEqual(
        [error.errorType, error.message],
        ["prompt_outputs_failed_validation", "Prompt outputs failed validation"]
      )
      assert.deepStrictEqual(
        Record.map(error.nodeErrors, ({ dependentOutputs, errors }) => [dependentOutputs, errors.length]),
        { "3": [["9"], 2], "4": [["9"], 1], "5": [["9"], 1] }
      )
      assert.deepStrictEqual(
        Array.map(ComfyError.invalidChoices(error), ({ inputName }) => inputName),
        ["sampler_name", "ckpt_name"]
      )
      assert.deepStrictEqual(error.nodeErrors["5"]?.errors[0]?.extraInfo, {
        inputName: "width",
        inputConfig: ["INT", { default: 512, min: 16, max: 16384, step: 8 }],
        receivedValue: 0
      })
      assert.deepStrictEqual(yield* comfy("GetQueue"), { running: [], pending: [] })
    })
  )
})

// -----------------------------------------------------------------------------
// As the recorded ComfyUIs did
// -----------------------------------------------------------------------------

const decodeRejected = Schema.decodeUnknownEffect(Wire.PromptRejected)

const decodePrompt = Schema.decodeUnknownEffect(Schema.Struct({ prompt: Schema.Record(Schema.String, Schema.Unknown) }))

const jsonOf = (body: Recording.Body | undefined): unknown =>
  body !== undefined && Recording.Body.guards.Json(body) ? body.value : undefined

// The dry run raises no exception, so it has no traceback.
const withoutTracebacks = (value: unknown): unknown =>
  Array.isArray(value)
    ? Array.map(value, (item) => withoutTracebacks(item))
    : Predicate.isObject(value)
      ? Record.map(
          Record.filter(value, (_, key) => key !== "traceback"),
          (item) => withoutTracebacks(item)
        )
      : value

// A refusal as plain data, without the issues of the input `ignored`.
const viewOf = (
  {
    details,
    errorType,
    extraInfo,
    message,
    nodeErrors
  }: Pick<ComfyError.PromptValidationError, "details" | "errorType" | "extraInfo" | "message" | "nodeErrors">,
  ignored?: string
): unknown =>
  withoutTracebacks({
    message,
    errorType,
    details,
    extraInfo,
    nodeErrors: Record.map(nodeErrors, (report) => ({
      ...report,
      errors: Array.filter(report.errors, (issue) => issue.extraInfo.inputName !== ignored)
    }))
  })

// The library's check also reports a DynamicCombo option that is none of its
// options, which ComfyUI leaves unexpanded without a word.
const ignoredIn: Readonly<Record<string, string>> = {
  "reject values out of range or not among the choices": "source_stats"
}

for (const version of Recording.recorded) {
  layer(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer)))(
    `A dry run of ComfyUI ${version}'s classes`,
    (it) => {
      // It reads a whole ComfyUI's classes, which takes seconds on a busy machine.
      it.effect(
        "refuses each prompt ComfyUI refused, with its report",
        () =>
          Effect.gen(function* () {
            const recording = yield* Recording.Recording
            const objectInfo = yield* decodeObjectInfo(yield* recording.objectInfo)
            // One for every refusal: a refused prompt changes nothing in it.
            const dryRun = yield* Layer.build(DryRun.layer({ objectInfo }))
            const refusals = Array.filter(
              recording.http,
              ({ request, response }) =>
                request.method === "POST" && request.url === "/prompt" && response.status === 400
            )
            assert.isAbove(refusals.length, 3)
            yield* Effect.forEach(refusals, ({ name, request, response }) =>
              Effect.gen(function* () {
                const expected = Wire.toRejection(yield* decodeRejected(jsonOf(response.body)), true)
                const { prompt } = yield* decodePrompt(jsonOf(request.body))
                const error = yield* Effect.provideContext(refusal({ workflow: prompt }), dryRun)
                assert.deepStrictEqual(viewOf(error, ignoredIn[name]), viewOf(expected), name)
              })
            )
          }),
        { timeout: 60_000 }
      )
    }
  )
}
