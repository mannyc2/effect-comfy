/**
 * What a record shows on purpose, and what it hides beside it: the table of
 * `docs/run-records.md`, row by row.
 */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Predicate, Record, type Schema, Stream, String } from "effect"
import { ComfyError } from "../../src/index.ts"
import { RunRecord } from "../../src/records/index.ts"
import type { ApiWorkflow } from "../../src/workflow/index.ts"
import { promptId } from "../reported.ts"
import { untyped } from "../untyped.ts"
import { Folder, recordOf } from "./recording.ts"

const mark = /^~[0-9a-f]{12}$/

/** The only node in the record of a run of this workflow. */
const recorded = (nodes: ApiWorkflow.ApiWorkflow) =>
  Effect.gen(function* () {
    const { workflow } = yield* recordOf(Stream.empty, { workflow: nodes })
    return yield* Effect.fromOption(Array.head(Record.toEntries(workflow ?? {})))
  })

const valueOf = (input: string, value: unknown) =>
  Effect.map(recorded({ "1": { class_type: "Any", inputs: { [input]: value } } }), ([, { inputs }]) => inputs[input])

layer(Folder)("an input", (it) => {
  it.effect.each<readonly [input: string, value: Schema.Json]>([
    ["steps", 20],
    ["cfg", 7.5],
    ["tiled", false],
    ["mask", null],
    ["sigmas", [14.6, 7.1, 0]],
    ["model", ["4", 0]],
    ["samples", ["3f2a9c01_2", 1]],
    ["text", ""],
    // Choices of ComfyUI's own nodes.
    ["sampler_name", "euler"],
    ["scheduler", "karras"],
    // The names of model files, where loaders have them.
    ["ckpt_name", "SDXL/base_1.0.safetensors"],
    ["clip_name2", "t5xxl.gguf"],
    ["loras.0.lora_name", "ink\\fine.safetensors"],
    ["control_net_name", "depth.pth"],
    ["lora_1", { on: true, lora: "ink/fine.safetensors", strength: 0.8 }],
    ["lora_2", { on: false, lora: null, strength: 1, strengthTwo: 0.5 }]
  ])("%s is shown when it is %j", ([input, value]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* valueOf(input, value), value)
    })
  )

  it.effect.each<readonly [input: string, value: unknown]>([
    ["text", "a cat"],
    // Neither is what it looks like in an input of another name.
    ["text", "euler"],
    ["text", "base.safetensors"],
    ["clip_l", "base.safetensors"],
    // A choice that only a custom node offers.
    ["sampler_name", "my sampler"],
    ["ckpt_name", "not a file"],
    ["ckpt_name", "a cat\n.safetensors"],
    ["ckpt_name", "/models/base.safetensors"],
    ["ckpt_name", "C:\\models\\base.safetensors"],
    ["ckpt_name", "~/base.safetensors"],
    ["ckpt_name", "sdxl/../../base.safetensors"],
    ["tags", ["a cat", 1, 2]],
    ["points", { x: 1 }],
    ["samples", ["3", 0.5]],
    ["lora_1", { on: true, lora: "fine.safetensors", strength: 1, note: "a cat" }],
    ["lora_1", { on: true, lora: "a cat", strength: 1 }],
    // What starts as a mark does could be taken for one.
    ["text", "~0123456789ab"]
  ])("%s is hidden when it is %j", ([input, value]) =>
    Effect.gen(function* () {
      const hidden = yield* valueOf(input, value)
      assert.match(Predicate.isString(hidden) ? hidden : "shown", mark)
      assert.notStrictEqual(hidden, value)
    })
  )

  it.effect.each<readonly [length: number, isShown: boolean]>([
    [32, true],
    [33, false]
  ])("that is a list of %i numbers is shown: %s", ([length, isShown]) =>
    Effect.gen(function* () {
      const list = Array.makeBy(length, (index) => index)
      assert.strictEqual(RunRecord.isHidden(yield* valueOf("points", list)), !isShown)
    })
  )

  it.effect("that is a link to a node with a hidden id still shows that it is one", () =>
    Effect.gen(function* () {
      const link = yield* valueOf("model", ["my loader", 2])
      const [source, output] = Array.isArray(link) ? link : []
      assert.match(String.String(source), mark)
      assert.strictEqual(output, 2)
    })
  )
})

layer(Folder)("a name in a workflow", (it) => {
  const long = String.repeat("x", 100)
  const places: ReadonlyArray<
    readonly [
      place: string,
      nameIn: (name: string) => ApiWorkflow.ApiWorkflow,
      read: (id: string, node: RunRecord.RecordedNode) => string,
      shown: ReadonlyArray<string>,
      hidden: ReadonlyArray<string>
    ]
  > = [
    [
      "a node's id",
      (name) => ({ [name]: { class_type: "Any", inputs: {} } }),
      (id) => id,
      ["3", "12:5", "12:5:7", "7.0.0.3", "3f2a9c01", "3f2a9c01_2"],
      ["my loader", "3a", "12:", ":5", "3f2a9c0", "3f2a9c01_x", "3 cats"]
    ],
    [
      "a node's class",
      (name) => ({ "1": { class_type: name, inputs: {} } }),
      (_, { class_type }) => class_type,
      ["KSampler", "Power Lora Loader (rgthree)", "workflows", long],
      [
        "workflow>My group",
        "workflow/My group",
        "SubgraphBlueprint.My graph",
        "~KSampler",
        "two\nlines",
        "a\ttab",
        `${long}x`,
        ""
      ]
    ],
    [
      "an input's name",
      (name) => ({ "1": { class_type: "Any", inputs: { [name]: 1 } } }),
      (_, { inputs }) => Array.join(Record.keys(inputs), ", "),
      ["ckpt_name", "_a", "loras.0.lora_name", "T5"],
      ["my prompt", "0", ".a", "prompt:", long]
    ]
  ]
  const rows = Array.flatMap(places, ([place, nameIn, read, shown, hidden]) => [
    ...Array.map(shown, (name) => [place, name, "shown", nameIn, read] as const),
    ...Array.map(hidden, (name) => [place, name, "hidden", nameIn, read] as const)
  ])

  it.effect.each(rows)("as %s, %j is %s", ([, name, expected, nameIn, read]) =>
    Effect.gen(function* () {
      const written = read(...(yield* recorded(nameIn(name))))
      assert.strictEqual(written === name ? "shown" : mark.test(written) ? "hidden" : written, expected)
    })
  )

  it.effect("is written for an output that was asked for as it is for the node", () =>
    Effect.gen(function* () {
      const saved = { class_type: "SaveImage", inputs: {} }
      const { outputs = [], workflow } = yield* recordOf(Stream.empty, {
        workflow: { "9": saved, "my viewer": saved },
        outputs: ["9", "my viewer"]
      })
      assert.deepStrictEqual(outputs, Record.keys(workflow ?? {}))
      assert.deepStrictEqual(
        Array.map(outputs, (each) => RunRecord.isHidden(each)),
        [false, true]
      )
    })
  )

  it.effect("is not there for a node's title, nor for an entry that is no node", () =>
    Effect.gen(function* () {
      const { workflow } = yield* recordOf(Stream.empty, {
        workflow: { "1": { class_type: "Any", inputs: {}, _meta: { title: "my node" } }, "2": untyped("a text") }
      })
      assert.deepStrictEqual(workflow, { "1": { class_type: "Any", inputs: {} } })
    })
  )
})

layer(Folder)("where a run went", (it) => {
  // A backend's id is one that whoever set up the host chose for it, such as `gpu-1`.
  it.effect("is shown with the host's backend, by the id that it has there", () =>
    Effect.gen(function* () {
      const record = yield* recordOf(Stream.empty, { url: "http://127.0.0.1:8188", backend: "gpu-1" })
      assert.deepStrictEqual(record.server, { url: "http://127.0.0.1:8188", backend: "gpu-1" })
    })
  )

  it.effect.each<readonly [url: string, shown: string | undefined]>([
    ["http://127.0.0.1:8188/", "http://127.0.0.1:8188"],
    ["https://comfy.example/of/someone", "https://comfy.example"],
    ["http://someone:password@gpu:8188?token=a#b", "http://gpu:8188"],
    ["http://[::1]:8188", "http://[::1]:8188"],
    ["not an address", undefined]
  ])("is shown of %s as %s", ([url, shown]) =>
    Effect.gen(function* () {
      assert.strictEqual((yield* recordOf(Stream.empty, { url })).server?.url, shown)
    })
  )

  it.effect.each<readonly [source: RunRecord.Source, isShown: boolean]>([
    [{ kind: "gallery", name: "flux_dev_example" }, true],
    [{ kind: "gallery", name: "wan2.2-t2v" }, true],
    [{ kind: "gallery", name: "someones-pack/flux" }, false],
    [{ kind: "saved", name: "flux_dev_example" }, false],
    [{ kind: "file", name: "flux_dev_example" }, false]
  ])("came from %j, whose name is shown: %s", ([source, isShown]) =>
    Effect.gen(function* () {
      const { source: written } = yield* recordOf(Stream.empty, { source })
      assert.strictEqual(written?.kind, source.kind)
      assert.strictEqual(written?.name === source.name, isShown)
      assert.strictEqual(RunRecord.isHidden(written?.name), !isShown)
    })
  )
})

const messageOf = (message: string) =>
  Effect.map(recordOf(Stream.fail(new ComfyError.RunFailed({ promptId, message }))), ({ outcome }) =>
    outcome !== undefined && RunRecord.Outcome.guards.Failed(outcome) ? outcome.message : "another outcome"
  )

layer(Folder)("what an error said", (it) => {
  // Each as PyTorch, safetensors or ComfyUI words it.
  it.effect.each<readonly [message: string]>([
    ["mat1 and mat2 shapes cannot be multiplied (77x768 and 1024x320)"],
    ["mat1 and mat2 must have the same dtype, but got Half and Float"],
    ["The size of tensor a (64) must match the size of tensor b (128) at non-singleton dimension 3"],
    [
      "Sizes of tensors must match except in dimension 1. Expected size 64 but got size 65 for tensor number 1 in the list"
    ],
    [
      "Given groups=1, weight of size [320, 4, 3, 3], expected input[2, 16, 128, 128] to have 4 channels, but got 16 channels instead"
    ],
    ["Expected all tensors to be on the same device, but found at least two devices, cuda:0 and cpu"],
    ["expected scalar type Half but found Float"],
    ["Input type (float) and bias type (struct c10::Half) should be the same"],
    ["Input type (torch.cuda.HalfTensor) and weight type (torch.FloatTensor) should be the same"],
    ["CUDA out of memory. Tried to allocate 2.50 GiB"],
    ["MPS backend out of memory."],
    ["Allocation on device"],
    ["CUDA error: device-side assert triggered"],
    ["Error while deserializing header: HeaderTooLarge"],
    ["ERROR: Could not detect model type of"],
    ["ERROR: clip input is invalid: None"],
    ["No space left on device"]
  ])("is kept when it is known: %s", ([message]) =>
    Effect.gen(function* () {
      assert.strictEqual(yield* messageOf(message), message)
      assert.strictEqual(yield* messageOf(`For a cat: ${message}, in a hat`), message)
    })
  )

  it.effect.each<readonly [message: string]>([
    ["cannot encode a cat"],
    ["expected scalar type Cat but found Float"],
    ["mat1 and mat2 shapes cannot be multiplied (a cat)"],
    [""]
  ])("is hidden when it is not: '%s'", ([message]) =>
    Effect.gen(function* () {
      assert.match(yield* messageOf(message), mark)
    })
  )
})
