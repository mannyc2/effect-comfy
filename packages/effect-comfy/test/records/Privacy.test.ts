/**
 * No text that someone wrote gets into a record. A marked text is put in every
 * place a run could carry one, and then looked for in the files.
 */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, FileSystem, Layer, Path, Record, Stream, String } from "effect"
import { ComfyClient, ComfyError, ComfySchema } from "../../src/index.ts"
import { RunRecord, type RunRecorder, RunRecords } from "../../src/records/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { EditorWorkflow, Template } from "../../src/workflow/index.ts"
import { promptId } from "../reported.ts"
import { directory, Folder, provideNew, recordOf, texts } from "./recording.ts"

const { RunEvent } = ComfySchema

const secret = "Zanzibar"

const workflow = {
  "3": {
    class_type: "KSampler",
    inputs: {
      seed: 1,
      steps: 20,
      cfg: 7.5,
      sampler_name: "euler",
      scheduler: `${secret} schedule`,
      denoise: 1,
      model: ["4", 0],
      positive: ["6", 0],
      latent_image: [secret, 0],
      broken_link: [secret, 0.5]
    },
    _meta: { title: `${secret} sampler`, note: secret }
  },
  "4": {
    class_type: "CheckpointLoaderSimple",
    inputs: { ckpt_name: "SDXL/base_1.0.safetensors" },
    _meta: { title: secret }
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
  "13": secret,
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

const events: ReadonlyArray<ComfySchema.RunEvent> = [
  RunEvent.cases.Queued.make({ promptId, queueNumber: 1, nodeErrors, workflow }),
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
  RunEvent.cases.Executed.make({
    promptId,
    nodeId: secret,
    output: { text: [secret], images: [{ filename: `${secret}.png`, subfolder: secret, type: "output" }] }
  })
]

const succeeded = RunEvent.cases.Succeeded.make({
  promptId,
  outputs: { [secret]: { images: [{ filename: `${secret}.png`, subfolder: secret, type: "output" }] } }
})

const requestError = (reason: ComfyError.ComfyRequestError["reason"]) => new ComfyError.ComfyRequestError({ reason })

// A node's error of which one part is a wording of PyTorch's, among text of the run.
const knownFailure = Stream.fail(
  new ComfyError.RunFailed({
    promptId,
    nodeId: "3",
    classType: "KSampler",
    exceptionType: "RuntimeError",
    message: `${secret}: expected scalar type ${secret} but found Float. mat1 and mat2 shapes cannot be multiplied (77x768 and 1024x320) ${secret}`
  })
)

// How a run can end, with the text in each place an error has for one.
const endings: ReadonlyArray<readonly [name: string, ending: Stream.Stream<ComfySchema.RunEvent, unknown>]> = [
  ["success", Stream.succeed(succeeded)],
  [
    "a node's error",
    Stream.fail(
      new ComfyError.RunFailed({
        promptId,
        nodeId: secret,
        classType: `workflow/${secret}`,
        exceptionType: `${secret} Error`,
        message: `Cannot draw "${secret}"`
      })
    )
  ],
  ["a node's error in a known wording", knownFailure],
  ["an interruption", Stream.fail(new ComfyError.RunInterrupted({ promptId, nodeId: secret }))],
  [
    "ComfyUI's validation",
    Stream.fail(
      new ComfyError.PromptValidationError({
        message: secret,
        errorType: "prompt_outputs_failed_validation",
        details: secret,
        extraInfo: { receivedValue: secret },
        nodeErrors
      })
    )
  ],
  [
    "ComfyUI's validation of the whole workflow",
    Stream.fail(new ComfyError.PromptValidationError({ message: secret, errorType: `${secret} error`, nodeErrors: {} }))
  ],
  [
    "the template's check",
    Stream.fail(
      new Template.TemplateInvalid({
        problems: [
          Template.Problem.cases.BadValue.make({
            name: `${secret}.text`,
            address: `${secret}.${secret} input`,
            message: `Expected a number, got "${secret}"`
          }),
          Template.Problem.cases.BadSettings.make({ message: secret }),
          Template.Problem.cases.UnknownNodeClass.make({ nodeId: secret, classType: `workflow>${secret}` }),
          Template.Problem.cases.AmbiguousName.make({ name: secret, candidates: [secret] })
        ]
      })
    )
  ],
  [
    "the conversion",
    Stream.fail(
      new EditorWorkflow.ConversionFailed({
        problems: [
          EditorWorkflow.Problem.cases.Malformed.make({ message: secret }),
          EditorWorkflow.Problem.cases.Unresolved.make({ nodeId: secret, input: `${secret} input`, reason: secret })
        ]
      })
    )
  ],
  [
    "a missing workflow",
    Stream.fail(new ComfyError.WorkflowNotFound({ path: ComfySchema.WorkflowPath.make(`${secret}.json`) }))
  ],
  [
    "an answer ComfyUI should not give",
    Stream.fail(requestError(new ComfyError.ErrorStatus({ status: 500, message: secret, body: secret })))
  ],
  ["a missing prompt", Stream.fail(new ComfyError.PromptNotFound({ promptId: ComfySchema.PromptId.make(secret) }))],
  ["another error", Stream.fail({ _tag: `${secret} error`, message: secret })],
  ["an error without a tag", Stream.fail(secret)],
  ["a defect", Stream.die(secret)]
]

const options: RunRecorder.Options = {
  workflow,
  source: { kind: "file", name: `${secret}.json` },
  url: `http://${secret}:${secret}@127.0.0.1:8188/${secret}?token=${secret}#${secret}`
}

// Where in `text` the marked one is, with what is around it.
const found = (text: string): ReadonlyArray<string> =>
  Array.map(Array.fromIterable(String.matchAll(String.toLowerCase(text), /.{0,40}zanzibar.{0,10}/g)), ([part]) => part)

// The mark of a prompt in the record of a run, and the key it was made with.
const markOf = (text: string) =>
  Effect.map(
    recordOf(Stream.empty, { workflow: { "6": { class_type: "CLIPTextEncode", inputs: { text } } } }),
    (record) => [record.key, record.workflow?.["6"]?.inputs.text] as const
  )

layer(Folder, { buildPerTest: true })("a text someone wrote", (it) => {
  for (const [name, ending] of endings) {
    it.effect(`stays out of the record of a run that ends with ${name}`, () =>
      Effect.gen(function* () {
        const record = yield* recordOf(Stream.concat(Stream.fromIterable(events), ending), options)
        assert.isDefined(record.outcome)
        const written = yield* texts
        assert.isNotEmpty(written)
        assert.deepStrictEqual(
          Array.flatMap(written, (text) => found(text)),
          []
        )
      })
    )

    it.effect(`stays out when nothing was queued before ${name}`, () =>
      Effect.gen(function* () {
        yield* recordOf(ending, options)
        assert.deepStrictEqual(
          Array.flatMap(yield* texts, (text) => found(text)),
          []
        )
      })
    )
  }

  it.effect("stays out as a file's name and a prompt id", () =>
    Effect.gen(function* () {
      yield* recordOf(Stream.make(RunEvent.cases.Started.make({ promptId: ComfySchema.PromptId.make(secret) })), {
        source: { kind: "gallery", name: `someones-pack/${secret}` }
      })
      yield* recordOf(Stream.empty, { source: { kind: "saved", name: secret } })
      const written = yield* texts
      assert.lengthOf(written, 2)
      assert.deepStrictEqual(
        Array.flatMap(written, (text) => found(text)),
        []
      )
      const fs = yield* FileSystem.FileSystem
      assert.deepStrictEqual(
        Array.flatMap(yield* fs.readDirectory(yield* directory), (file) => found(file)),
        []
      )
    })
  )

  it.effect("leaves what is a setting, a model's name or a part of the graph", () =>
    Effect.gen(function* () {
      const record = yield* recordOf(Stream.fromIterable(events), options)
      const { "3": sampler, "4": loader, "7": flux, "8": other } = record.workflow ?? {}
      const { broken_link, latent_image, scheduler, ...shown } = sampler?.inputs ?? {}
      assert.deepStrictEqual(shown, {
        seed: 1,
        steps: 20,
        cfg: 7.5,
        sampler_name: "euler",
        denoise: 1,
        model: ["4", 0],
        positive: ["6", 0]
      })
      const mark = /^~[0-9a-f]{12}$/
      assert.match(String.String(scheduler), mark)
      assert.match(String.String(broken_link), mark)
      // A link still shows that it is one.
      const [source, output] = Array.isArray(latent_image) ? latent_image : []
      assert.match(String.String(source), mark)
      assert.strictEqual(output, 0)
      assert.deepStrictEqual(loader, {
        class_type: "CheckpointLoaderSimple",
        inputs: { ckpt_name: "SDXL/base_1.0.safetensors" }
      })
      assert.strictEqual(flux?.inputs.guidance, 3.5)
      // Every input of the custom node is there, so that a change of one shows.
      assert.deepStrictEqual(Record.keys(other?.inputs ?? {}), Record.keys(workflow["8"].inputs))
      assert.deepStrictEqual(
        Record.filter(other?.inputs ?? {}, (value) => !RunRecord.isHidden(value)),
        {}
      )
      assert.strictEqual(record.server?.url, "http://127.0.0.1:8188")
    })
  )

  it.effect("shows the rows of a LoRA list, lists of numbers and a template that ComfyUI ships", () =>
    Effect.gen(function* () {
      const rows = {
        lora_1: { on: true, lora: "ink/fine.safetensors", strength: 0.8 },
        lora_2: { on: false, lora: null, strength: 1, strengthTwo: 0.5 },
        sigmas: [14.6, 7.1, 0],
        empty: ""
      }
      const record = yield* recordOf(Stream.empty, {
        workflow: { "1": { class_type: "Power Lora Loader (rgthree)", inputs: rows } },
        source: { kind: "gallery", name: "flux_dev_example" }
      })
      assert.deepStrictEqual(record.workflow?.["1"]?.inputs, rows)
      assert.deepStrictEqual(record.source, { kind: "gallery", name: "flux_dev_example" })
    })
  )

  it.effect("keeps only the known wording of an error", () =>
    Effect.gen(function* () {
      const { outcome } = yield* recordOf(knownFailure)
      assert.deepStrictEqual(outcome, {
        _tag: "Failed",
        node: "3",
        classType: "KSampler",
        exceptionType: "RuntimeError",
        outOfMemory: false,
        message: "mat1 and mat2 shapes cannot be multiplied (77x768 and 1024x320)"
      })
    })
  )

  it.effect("has the same mark in each record of a folder, and another in another folder", () =>
    Effect.gen(function* () {
      const before = yield* markOf("a cat")
      assert.deepStrictEqual(yield* markOf("a cat"), before)
      const [key, changed] = yield* markOf("a dog")
      assert.strictEqual(key, before[0])
      assert.notStrictEqual(changed, before[1])
      const fs = yield* FileSystem.FileSystem
      const [otherKey, other] = yield* provideNew(
        markOf("a cat"),
        RunRecords.layerWith({ directory: yield* fs.makeTempDirectoryScoped() })
      )
      assert.notStrictEqual(otherKey, key)
      assert.notStrictEqual(other, before[1])
    })
  )

  it.effect("cannot be read by others on the machine, and neither can the key", () =>
    Effect.gen(function* () {
      yield* recordOf(Stream.empty)
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const at = yield* directory
      const modes = yield* Effect.forEach(yield* fs.readDirectory(at), (file) =>
        Effect.map(fs.stat(path.join(at, file)), ({ mode }) => (mode & 0o777).toString(8))
      )
      assert.deepStrictEqual(modes, ["600", "600"])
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
      assert.deepStrictEqual(
        Array.flatMap(yield* texts, (text) => found(text)),
        []
      )
      assert.isTrue(RunRecord.isHidden(record.workflow?.["6"]?.inputs.text))
    }).pipe(Effect.scoped)
  )
})
