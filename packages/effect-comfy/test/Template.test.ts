import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, Random, Schema } from "effect"
import { ComfyRpcs, NodeSpec, Template } from "../src/index.ts"
import { objectInfo } from "./fixtures/objectInfo.ts"

// The fixture is known to decode; a failure there is a broken test, not a result.
const specs = Schema.decodeUnknownEffect(Schema.Record(Schema.String, ComfyRpcs.NodeDefinition))(objectInfo).pipe(
  Effect.map(NodeSpec.fromObjectInfo),
  Effect.orDie
)

// ComfyUI's default text-to-image workflow, as Export (API) writes it.
const txt2img: ComfyRpcs.Workflow = {
  "3": {
    class_type: "KSampler",
    inputs: {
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
    },
    _meta: { title: "KSampler" }
  },
  "4": {
    class_type: "CheckpointLoaderSimple",
    inputs: { ckpt_name: "v1-5-pruned-emaonly.safetensors" },
    _meta: { title: "Load Checkpoint" }
  },
  "5": {
    class_type: "EmptyLatentImage",
    inputs: { width: 512, height: 512, batch_size: 1 },
    _meta: { title: "Empty Latent Image" }
  },
  "6": {
    class_type: "CLIPTextEncode",
    inputs: { text: "a cat in a hat", clip: ["4", 1] },
    _meta: { title: "Positive" }
  },
  "7": {
    class_type: "CLIPTextEncode",
    inputs: { text: "blurry", clip: ["4", 1] },
    _meta: { title: "Negative" }
  },
  "8": {
    class_type: "VAEDecode",
    inputs: { samples: ["3", 0], vae: ["4", 2] },
    _meta: { title: "VAE Decode" }
  },
  "9": {
    class_type: "SaveImage",
    inputs: { filename_prefix: "ComfyUI", images: ["8", 0] },
    _meta: { title: "Save Image", cnr_id: "comfy-core" }
  }
}

const make = (workflow: ComfyRpcs.Workflow, settings?: Template.Settings) =>
  Effect.flatMap(specs, (all) => Template.make(workflow, all, settings))

const problemsOf = <A>(effect: Effect.Effect<A, Template.TemplateInvalid>) =>
  Effect.map(Effect.flip(effect), (error) => error.problems)

const parameterAt = (template: Template.Template, address: string) =>
  Array.findFirst(template.parameters, (parameter) => parameter.address === address).pipe(
    Option.getOrElse(() => assert.fail(`no parameter ${address}`))
  )

const inputs = (workflow: Readonly<Record<string, Template.ApiNode>>, node: string) => workflow[node]?.inputs ?? {}

describe("Template.make", () => {
  it.effect("lists every input that takes a value, and the output nodes", () =>
    Effect.gen(function* () {
      const template = yield* make(txt2img)
      assert.deepStrictEqual(
        Array.map(template.parameters, (parameter) => parameter.address),
        [
          "3.seed",
          "3.steps",
          "3.cfg",
          "3.sampler_name",
          "3.scheduler",
          "3.denoise",
          "4.ckpt_name",
          "5.width",
          "5.height",
          "5.batch_size",
          "6.text",
          "7.text",
          "9.filename_prefix"
        ]
      )
      const text = template.parameters[10]
      assert.deepStrictEqual(text?.names, ["Positive.text"])
      assert.strictEqual(text?.value, "a cat in a hat")
      assert.deepStrictEqual(template.outputs, [{ node: "9", classType: "SaveImage", title: "Save Image" }])
    })
  )

  it.effect("lists optional inputs the workflow leaves out", () =>
    Effect.gen(function* () {
      const template = yield* make({
        "1": { class_type: "LoadImage", inputs: { image: "cat.png" } },
        "2": {
          class_type: "ImageScaleBy",
          inputs: { image: ["1", 0], upscale_method: "area", scale_by: 2 }
        }
      })
      const sharpen = parameterAt(template, "2.sharpen")
      assert.isFalse(sharpen.required)
      assert.isUndefined(sharpen.value)
    })
  )

  it.effect("reports every problem at once", () =>
    Effect.gen(function* () {
      const problems = yield* problemsOf(
        make({
          ...txt2img,
          "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "missing.safetensors" } },
          "5": { class_type: "EmptyLatentImage", inputs: { width: 512, height: 512, batch_size: 1, widht: 640 } },
          "10": { class_type: "UpscaleModelLoader", inputs: { model_name: "4x.pth" } },
          "11": "not a node"
        })
      )
      assert.deepStrictEqual(problems, [
        { _tag: "MalformedNode", node: "11", message: "Expected object" },
        { _tag: "UnknownInput", node: "5", classType: "EmptyLatentImage", input: "widht" },
        { _tag: "UnknownNodeClass", node: "10", classType: "UpscaleModelLoader" },
        {
          _tag: "BadValue",
          name: "4.ckpt_name",
          address: "4.ckpt_name",
          message: `Expected "sd_xl_base_1.0.safetensors" | "v1-5-pruned-emaonly.safetensors"`
        }
      ])
      const message = new Template.TemplateInvalid({ problems }).message
      assert.include(message, `Node 5 sets "widht", which EmptyLatentImage does not have`)
      assert.include(message, `"4.ckpt_name" (4.ckpt_name)`)
    })
  )

  it.effect("recognizes the editor's format", () =>
    Effect.gen(function* () {
      const problems = yield* problemsOf(make({ nodes: [], links: [], version: 0.4 }))
      assert.deepStrictEqual(problems, [{ _tag: "EditorFormat" }])
    })
  )

  it.effect("accepts the dotted inputs of a dynamic input and hidden inputs", () =>
    Effect.gen(function* () {
      const template = yield* make({
        "1": {
          class_type: "ExampleDynamic",
          inputs: { "values.value0": ["2", 0], either: ["2", 0], anything: ["2", 0] }
        },
        "2": { class_type: "LoadImage", inputs: { image: "dog.png" } },
        "3": { class_type: "SaveImage", inputs: { images: ["2", 0], filename_prefix: "x", prompt: {} } }
      })
      assert.strictEqual(template.parameters.length, 2)
    })
  )

  it.effect("adds declared names, descriptions and defaults", () =>
    Effect.gen(function* () {
      const template = yield* make(txt2img, {
        description: "A cat",
        params: {
          prompt: { input: "Positive.text", description: "What to draw" },
          steps: { input: "3.steps", default: 30 }
        }
      })
      const prompt = parameterAt(template, "6.text")
      assert.deepStrictEqual(prompt.names, ["Positive.text", "prompt"])
      assert.strictEqual(prompt.description, "What to draw")
      assert.strictEqual(inputs(template.workflow, "3")["steps"], 30)
      assert.strictEqual(template.description, "A cat")
    })
  )

  it.effect("rejects declared names and defaults that cannot work", () =>
    Effect.gen(function* () {
      const problems = yield* problemsOf(
        make(txt2img, {
          params: {
            nothing: { input: "Positive.txt" },
            model: { input: "KSampler.model" },
            "Negative.text": { input: "6.text" },
            steps: { input: "3.steps", default: 0 },
            width: { input: "5.width", default: 640 },
            wide: { input: "Empty Latent Image.width", default: 768 }
          }
        })
      )
      assert.deepStrictEqual(problems, [
        { _tag: "UnknownName", name: "Positive.txt" },
        { _tag: "NotSettable", name: "KSampler.model", address: "3.model", reason: "it is connected to node 4" },
        { _tag: "AmbiguousName", name: "Negative.text", candidates: ["6.text", "7.text"] },
        {
          _tag: "BadValue",
          name: "steps",
          address: "3.steps",
          message: "Expected a value greater than or equal to 1"
        },
        { _tag: "Conflict", address: "5.width", names: ["width", "wide"] }
      ])
    })
  )
})

describe("Template.apply", () => {
  it.effect("sets values by address, title and declared name, leaving the template as it was", () =>
    Effect.gen(function* () {
      const template = yield* make(txt2img, { params: { prompt: { input: "Positive.text" } } })
      const workflow = yield* Template.apply(template, {
        prompt: "a dog",
        "Negative.text": "dark",
        "3.steps": 25,
        "KSampler.sampler_name": "dpmpp_2m"
      })
      assert.strictEqual(inputs(workflow, "6")["text"], "a dog")
      assert.strictEqual(inputs(workflow, "7")["text"], "dark")
      assert.strictEqual(inputs(workflow, "3")["steps"], 25)
      assert.strictEqual(inputs(workflow, "3")["sampler_name"], "dpmpp_2m")
      assert.deepStrictEqual(inputs(workflow, "3")["model"], ["4", 0])
      assert.deepStrictEqual(workflow["9"]?.["_meta"], { title: "Save Image", cnr_id: "comfy-core" })
      assert.strictEqual(inputs(template.workflow, "6")["text"], "a cat in a hat")
    })
  )

  it.effect("reports every bad name and value at once", () =>
    Effect.gen(function* () {
      const template = yield* make({
        ...txt2img,
        "7": { class_type: "CLIPTextEncode", inputs: { text: "blurry", clip: ["4", 1] }, _meta: { title: "Positive" } }
      })
      const problems = yield* problemsOf(
        Template.apply(template, {
          "Positive.text": "x",
          "3.model": "nope",
          "3.steps": 0,
          "3.sampler_name": "ddim",
          "KSampler.cfg": 7,
          "3.cfg": 6,
          denoise: 0.5
        })
      )
      assert.deepStrictEqual(problems, [
        { _tag: "AmbiguousName", name: "Positive.text", candidates: ["6.text", "7.text"] },
        { _tag: "NotSettable", name: "3.model", address: "3.model", reason: "it is connected to node 4" },
        {
          _tag: "BadValue",
          name: "3.steps",
          address: "3.steps",
          message: "Expected a value greater than or equal to 1"
        },
        {
          _tag: "BadValue",
          name: "3.sampler_name",
          address: "3.sampler_name",
          message: `Expected "euler" | "euler_ancestral" | "dpmpp_2m"`
        },
        { _tag: "UnknownName", name: "denoise" },
        { _tag: "Conflict", address: "3.cfg", names: ["KSampler.cfg", "3.cfg"] }
      ])
    })
  )

  it.effect("sets an optional input the workflow left out, and requires required ones", () =>
    Effect.gen(function* () {
      const template = yield* make({
        "1": { class_type: "LoadImage", inputs: { image: "cat.png" } },
        "2": { class_type: "ImageScaleBy", inputs: { image: ["1", 0], scale_by: 2 } }
      })
      const missing = yield* problemsOf(Template.apply(template, { "2.sharpen": true }))
      assert.deepStrictEqual(missing, [{ _tag: "MissingValue", address: "2.upscale_method" }])
      const workflow = yield* Template.apply(template, { "2.sharpen": true, "2.upscale_method": "area" })
      assert.deepStrictEqual(inputs(workflow, "2"), {
        image: ["1", 0],
        scale_by: 2,
        sharpen: true,
        upscale_method: "area"
      })
    })
  )

  it.effect("keeps seeds unless asked to randomize them", () =>
    Effect.gen(function* () {
      const template = yield* make(txt2img)
      const kept = yield* Template.apply(template, {})
      assert.strictEqual(inputs(kept, "3")["seed"], 156680208700286)

      const drawn = yield* Template.apply(template, {}, { randomizeSeeds: true }).pipe(Random.withSeed("test"))
      const seed = inputs(drawn, "3")["seed"]
      assert.isTrue(Number.isSafeInteger(seed) && seed !== 156680208700286)

      const given = yield* Template.apply(template, { "3.seed": 7 }, { randomizeSeeds: true })
      assert.strictEqual(inputs(given, "3")["seed"], 7)
    })
  )
})
