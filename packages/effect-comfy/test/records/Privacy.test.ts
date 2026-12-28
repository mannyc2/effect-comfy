/**
 * No text that someone wrote gets into a record. A marked text is put in every
 * place a run could carry one, and then looked for in every byte that is
 * written. What a record shows on purpose is in `shown.test.ts`.
 */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Record, Stream, String } from "effect"
import { ComfyClient, ComfyError, ComfySchema } from "../../src/index.ts"
import { RunRecord, type RunRecorder } from "../../src/records/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { EditorWorkflow, Template, WorkflowProblem } from "../../src/workflow/index.ts"
import { promptId } from "../reported.ts"
import { untyped } from "../untyped.ts"
import { files, Folder, recordOf, texts } from "./recording.ts"

const Problem = WorkflowProblem.WorkflowProblem

const { RunEvent } = ComfySchema

const secret = "Zanzibar"

const workflow = {
  "3": {
    class_type: "KSampler",
    inputs: { seed: 1, scheduler: `${secret} schedule`, latent_image: [secret, 0], broken_link: [secret, 0.5] },
    _meta: { title: `${secret} sampler`, note: secret }
  },
  "6": {
    class_type: "CLIPTextEncode",
    inputs: { text: `a photo of ${secret}`, clip: ["4", 1], sampler_name: secret, [`${secret} input`]: "euler" }
  },
  // The prompts of this node are in inputs that sound like a loader's.
  "7": {
    class_type: "CLIPTextEncodeFlux",
    inputs: { clip_l: `${secret}.safetensors`, t5xxl: `${secret}\n.ckpt`, guidance: 3.5 }
  },
  "8": {
    class_type: "SomeoneElsesNode",
    inputs: {
      text: `${secret}.safetensors`,
      model: `/home/${secret}/models/a.safetensors`,
      model_name: `C:\\${secret}\\a.safetensors`,
      vae_name: `~/${secret}/a.safetensors`,
      model_path: `../../home/${secret}/a.safetensors`,
      clip_name: `loras\\..\\..\\${secret}\\a.safetensors`,
      lora_name: `<lora:${secret}:1>.safetensors`,
      unet_name: `${secret} is not a file`,
      list: [secret],
      lists: [[secret, 1, "a.safetensors"]],
      object: { prompt: secret },
      row: { on: true, lora: "a.safetensors", strength: 1, note: secret },
      other_row: { on: true, lora: secret, strength: 1 },
      marked: `~${secret}`
    }
  },
  "9": { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: `${secret}/cat` }, comment: secret },
  "10": { class_type: "LoadImage", inputs: { image: `${secret}.png` } },
  "11": { class_type: `workflow>${secret}`, inputs: {} },
  "12": { class_type: `SubgraphBlueprint.${secret}`, inputs: {} },
  "13": untyped(secret),
  [secret]: { class_type: "EmptyLatentImage", inputs: { width: 512, height: 512, batch_size: 1 } }
}

const nodeErrors: ComfySchema.NodeErrors = {
  [secret]: {
    classType: `workflow>${secret}`,
    dependentOutputs: [secret],
    errors: [
      {
        type: "value_not_in_list",
        message: `${secret} is not in the list`,
        details: `ckpt_name: '${secret}' not in ['${secret}']`,
        extraInfo: { inputName: `${secret} input`, receivedValue: secret, nodeTitle: secret }
      },
      { type: `${secret} went wrong`, message: secret, details: secret, extraInfo: {} }
    ]
  }
}

const picture = { filename: `${secret}.png`, subfolder: secret, type: "output" } as const

const events = Stream.fromIterable<ComfySchema.RunEvent>([
  // Not made with `make`, which refuses a workflow with an entry that is no node.
  { _tag: "Queued", promptId, queueNumber: 1, nodeErrors, workflow, outputs: ["9", secret] },
  RunEvent.cases.Started.make({ promptId }),
  RunEvent.cases.Cached.make({ promptId, nodes: ["4", `${secret} cached`] }),
  RunEvent.cases.ProgressState.make({
    promptId,
    nodes: {
      [secret]: { nodeId: secret, displayNodeId: secret, realNodeId: secret, state: "running", value: 0, max: 1 }
    }
  }),
  RunEvent.cases.Executing.make({ promptId, nodeId: secret }),
  RunEvent.cases.Progress.make({ promptId, nodeId: secret, value: 1, max: 2 }),
  RunEvent.cases.Executed.make({ promptId, nodeId: secret, output: { text: [secret], images: [picture] } })
])

// How a run can end, with the text in each place that has room for one.
const errors: Readonly<Record<string, unknown>> = {
  "a node's error": new ComfyError.RunFailed({
    promptId,
    nodeId: secret,
    classType: `workflow/${secret}`,
    exceptionType: `${secret} Error`,
    message: `Cannot draw "${secret}"`
  }),
  "a node's error in a known wording": new ComfyError.RunFailed({
    promptId,
    nodeId: "3",
    classType: "KSampler",
    exceptionType: "RuntimeError",
    message: `${secret}: expected scalar type ${secret} but found Float. mat1 and mat2 shapes cannot be multiplied (77x768 and 1024x320) ${secret}`
  }),
  "an interruption": new ComfyError.RunInterrupted({ promptId, nodeId: secret }),
  "ComfyUI's validation": new ComfyError.PromptValidationError({
    message: secret,
    errorType: "prompt_outputs_failed_validation",
    details: secret,
    extraInfo: { receivedValue: secret },
    nodeErrors
  }),
  "ComfyUI's validation of the whole workflow": new ComfyError.PromptValidationError({
    message: secret,
    errorType: `${secret} error`,
    nodeErrors: {}
  }),
  "a node that ComfyUI does not have": new ComfyError.PromptValidationError({
    message: secret,
    errorType: "missing_node_type",
    details: secret,
    extraInfo: { nodeId: secret, classType: `workflow/${secret}`, nodeTitle: secret },
    nodeErrors: {}
  }),
  "the template's check": new Template.TemplateInvalid({
    problems: [
      Problem.cases.BadValue.make({
        nodeId: secret,
        classType: `workflow>${secret}`,
        input: `${secret} input`,
        name: `${secret}.text`,
        message: `Expected a number, got "${secret}"`
      }),
      Problem.cases.BadSettings.make({ message: secret }),
      Problem.cases.UnknownNodeClass.make({ nodeId: secret, classType: `workflow>${secret}` }),
      Problem.cases.AmbiguousName.make({ name: secret, candidates: [secret] })
    ]
  }),
  "the conversion": new EditorWorkflow.ConversionFailed({
    problems: [
      Problem.cases.Malformed.make({ message: secret }),
      Problem.cases.Unresolved.make({
        nodeId: secret,
        classType: `workflow>${secret}`,
        input: `${secret} input`,
        reason: secret
      })
    ]
  }),
  "a missing workflow": new ComfyError.WorkflowNotFound({ path: ComfySchema.WorkflowPath.make(`${secret}.json`) }),
  "an answer ComfyUI should not give": new ComfyError.ComfyRequestError({
    reason: new ComfyError.ErrorStatus({ status: 500, message: secret, body: secret })
  }),
  "a missing prompt": new ComfyError.PromptNotFound({ promptId: ComfySchema.PromptId.make(secret) }),
  "another error": { _tag: `${secret} error`, message: secret },
  "an error without a tag": secret
}

const endings: ReadonlyArray<readonly [name: string, ending: Stream.Stream<ComfySchema.RunEvent, unknown>]> = [
  [
    "success",
    Stream.succeed(RunEvent.cases.Succeeded.make({ promptId, outputs: { [secret]: { images: [picture] } } }))
  ],
  ["a defect", Stream.die(secret)],
  ...Array.map(Record.toEntries(errors), ([name, error]) => [name, Stream.fail(error)] as const)
]

const options: RunRecorder.Options = {
  workflow,
  outputs: ["9", secret],
  source: { kind: "file", name: `${secret}.json` },
  url: `http://${secret}:${secret}@127.0.0.1:8188/${secret}?token=${secret}#${secret}`
}

/** Where the marked text is in the folder, with what is around it. */
const found = Effect.gen(function* () {
  const written = [...(yield* texts), ...(yield* files)]
  return Array.flatMap(written, (text) =>
    Array.map(Array.fromIterable(String.matchAll(text, /.{0,40}zanzibar.{0,10}/gi)), ([part]) => part)
  )
})

layer(Folder, { buildPerTest: true })("a text someone wrote", (it) => {
  it.effect.each(endings)("stays out of the record of a run that ends with %s", ([, ending]) =>
    Effect.gen(function* () {
      const { nodes, outcome } = yield* recordOf(Stream.concat(events, ending), options)
      assert.isDefined(outcome)
      assert.lengthOf(Record.keys(nodes), 1)
      // And of one that was never queued.
      yield* recordOf(ending, options)
      assert.deepStrictEqual(yield* found, [])
    })
  )

  it.effect.each<readonly [source: RunRecord.Source]>([
    [{ kind: "gallery", name: `someones-pack/${secret}` }],
    [{ kind: "saved", name: secret }],
    [{ kind: "file", name: secret }]
  ])("stays out as the name of %j", ([source]) =>
    Effect.gen(function* () {
      const record = yield* recordOf(Stream.empty, { source })
      assert.strictEqual(record.source?.kind, source.kind)
      assert.deepStrictEqual(yield* found, [])
    })
  )

  it.effect("stays out as the id of a prompt", () =>
    Effect.gen(function* () {
      const event = RunEvent.cases.Started.make({ promptId: ComfySchema.PromptId.make(secret) })
      const record = yield* recordOf(Stream.make(event))
      assert.isTrue(RunRecord.isHidden(record.promptId))
      assert.deepStrictEqual(yield* found, [])
    })
  )
})

const Fake = FakeComfy.layerClientWith({
  onPrompt: () =>
    Effect.succeed(
      FakeComfy.Outcome.cases.Fail.make({
        nodeId: "6",
        exceptionType: "ValueError",
        message: `cannot encode "${secret}"`,
        traceback: [secret]
      })
    )
})

layer(Layer.merge(Folder, Fake), { buildPerTest: true })("a prompt run through a client", (it) => {
  it.effect("stays out of the record", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const template = Record.map(Samples.txt2img, (node) => ({ ...Object(node), _meta: { title: secret } }))
      const run = comfy("RunTemplate", {
        source: ComfySchema.TemplateSource.cases.Inline.make({ workflow: template }),
        params: { "6.text": `a photo of ${secret}` },
        withWorkflow: true
      })
      const record = yield* recordOf(run, { comfy })
      assert.isTrue(RunRecord.isHidden(record.workflow?.["6"]?.inputs.text))
      assert.deepStrictEqual(yield* found, [])
    }).pipe(Effect.scoped)
  )
})
