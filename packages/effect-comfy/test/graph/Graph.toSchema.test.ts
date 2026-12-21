import { assert, describe, expectTypeOf, it } from "@effect/vitest"
import { Effect, Record, Result, Schema, SchemaIssue } from "effect"
import { Graph } from "../../src/graph/index.ts"
import * as Nodes from "../fixtures/nodes.ts"

// What a form shows for a value: every problem, each with the path to it.
const problems = (schema: Schema.Top, value: unknown) =>
  Result.match(Schema.decodeUnknownResult(Schema.toType(schema), { errors: "all" })(value), {
    onSuccess: () => [],
    onFailure: (error) => SchemaIssue.makeFormatterStandardSchemaV1()(error.issue).issues
  })

const takes = (schema: Schema.Top, value: unknown) => Schema.is(Schema.toType(schema))(value)

// The default JSON Schema gives a value, as a form reads it.
const defaultOf = (schema: Schema.Top) => Schema.toJsonSchemaDocument(schema).schema["default"]

// A class with a DynamicCombo whose options add values that can be left
// out, or one that cannot.
const SaveAdvanced = Graph.node("SaveImageAdvanced", {
  inputs: {
    images: Graph.link("IMAGE"),
    format: Graph.dynamicCombo({
      png: { compression: Graph.int({ default: 6, min: 0, max: 9 }) },
      exr: { bit_depth: Graph.combo(["16-bit", "32-bit"]) }
    }),
    prefix: Graph.optional(Graph.string())
  },
  outputs: []
})

// Values with a default, or none, that only running the code tells.
const settingsOf = (steps: number | undefined, options?: Graph.NumberOptions) =>
  Graph.toSchema(
    Graph.node("Settings", {
      inputs: {
        steps: Graph.int({ default: steps }),
        cfg: Graph.float(options),
        seed: Graph.int({ default: undefined, min: 0 })
      },
      outputs: []
    })
  )

describe("Graph.toSchema", () => {
  it("takes a whole number within an int's bounds, of any size", () => {
    const seed = Graph.toSchema(Nodes.KSampler.inputs.seed)
    expectTypeOf(seed).toEqualTypeOf<Schema.Codec<number>>()
    assert.isTrue(takes(seed, 0))
    assert.isTrue(takes(seed, 2 ** 60))
    assert.deepStrictEqual(problems(seed, 2.5), [{ path: [], message: "Expected an integer" }])
    assert.deepStrictEqual(problems(seed, -1), [{ path: [], message: "Expected a value greater than or equal to 0" }])
    assert.deepStrictEqual(problems(seed, 2 ** 65), [
      { path: [], message: "Expected a value less than or equal to 18446744073709550000" }
    ])
    assert.deepStrictEqual(problems(seed, "7"), [{ path: [], message: "Expected number" }])
    assert.isTrue(takes(Graph.toSchema(Graph.int()), -5))
  })

  it("takes any finite number within a float's bounds", () => {
    const denoise = Graph.toSchema(Nodes.KSampler.inputs.denoise)
    assert.isTrue(takes(denoise, 0.35))
    assert.deepStrictEqual(problems(denoise, 1.5), [{ path: [], message: "Expected a value less than or equal to 1" }])
    assert.isFalse(takes(denoise, Number.NaN))
    assert.isFalse(takes(Graph.toSchema(Graph.float()), Number.POSITIVE_INFINITY))
  })

  it("takes text, true or false, a combo's choices, and any file name", () => {
    assert.isTrue(takes(Graph.toSchema(Nodes.CLIPTextEncode.inputs.text), ""))
    assert.isFalse(takes(Graph.toSchema(Nodes.CLIPTextEncode.inputs.text), 7))
    assert.isTrue(takes(Graph.toSchema(Nodes.ImageScaleBy.inputs.sharpen), false))
    assert.isFalse(takes(Graph.toSchema(Nodes.ImageScaleBy.inputs.sharpen), "false"))

    const sampler = Graph.toSchema(Nodes.KSampler.inputs.sampler_name)
    expectTypeOf(sampler).toEqualTypeOf<Schema.Codec<"euler" | "euler_ancestral" | "dpmpp_2m">>()
    assert.isTrue(takes(sampler, "dpmpp_2m"))
    assert.deepStrictEqual(problems(sampler, "lanczos"), [
      { path: [], message: 'Expected "euler" | "euler_ancestral" | "dpmpp_2m"' }
    ])
    assert.isTrue(takes(Graph.toSchema(Graph.combo([1, 2, 4])), 2))
    assert.isFalse(takes(Graph.toSchema(Graph.combo([1, 2, 4])), "2"))

    const image = Graph.toSchema(Nodes.LoadImage.inputs.image)
    expectTypeOf(image).toEqualTypeOf<Schema.Codec<string>>()
    assert.isTrue(takes(image, "never-uploaded.png"))
    assert.isFalse(takes(image, 3))
  })

  it("records an input's default as the schema's default", () => {
    assert.strictEqual(defaultOf(Graph.toSchema(Nodes.KSampler.inputs.steps)), 20)
    assert.strictEqual(defaultOf(Graph.toSchema(Nodes.KSampler.inputs.sampler_name)), "euler")
    assert.strictEqual(defaultOf(Graph.toSchema(Nodes.ImageScaleBy.inputs.sharpen)), false)
    assert.isUndefined(defaultOf(Graph.toSchema(Nodes.CLIPTextEncode.inputs.text)))
    const document = Schema.toJsonSchemaDocument(Graph.toSchema(Nodes.EmptyLatentImage))
    assert.deepStrictEqual(document.schema["properties"], {
      width: { type: "integer", minimum: 16, maximum: 16384, default: 512 },
      height: { type: "integer", minimum: 16, maximum: 16384, default: 512 },
      batch_size: { type: "integer", minimum: 1, maximum: 4096, default: 1 }
    })
  })

  it.effect("takes a DynamicCombo's option as add does: the key alone, or the key with the values it adds", () =>
    Effect.gen(function* () {
      const format = Graph.toSchema(SaveAdvanced.inputs.format)
      expectTypeOf(format.Type).toEqualTypeOf<
        | "png"
        | { readonly png: { readonly compression?: number } }
        | { readonly exr: { readonly bit_depth: "16-bit" | "32-bit" } }
      >()
      assert.isTrue(takes(format, "png"))
      assert.isTrue(takes(format, { png: { compression: 9 } }))
      assert.isTrue(takes(format, { exr: { bit_depth: "32-bit" } }))
      // exr's bit depth has no default, so the key alone is not enough.
      assert.isFalse(takes(format, "exr"))
      assert.isFalse(takes(format, "gif"))
      assert.isFalse(takes(format, { png: { compression: 12 } }))
      // Each option says what it lacks.
      assert.deepStrictEqual(problems(format, { exr: { bit_depth: "8-bit" } }), [
        { path: ["png"], message: "Missing key" },
        { path: ["exr", "bit_depth"], message: 'Expected "16-bit" | "32-bit"' }
      ])

      // The link webp adds is given in code, so its key alone is a value.
      const lossy = Graph.toSchema(
        Graph.dynamicCombo({
          webp: { quality: Graph.optional(Graph.int({ min: 1, max: 100 })), mask: Graph.link("MASK") }
        })
      )
      expectTypeOf(lossy.Type).toEqualTypeOf<"webp" | { readonly webp: { readonly quality?: number } }>()
      assert.isTrue(takes(lossy, "webp"))
      assert.isTrue(takes(lossy, { webp: { quality: 80 } }))
      assert.isFalse(takes(lossy, { webp: { quality: 0 } }))

      const png = yield* Schema.decodeEffect(format)({ png: {} })
      const workflow = Graph.build((graph) => {
        const photo = graph.node("LoadImage", { image: "cat.png" })
        graph.add(SaveAdvanced, { images: photo.output(0), format: png })
      })
      assert.deepStrictEqual(workflow["2"]?.inputs, { images: ["1", 0], format: "png", "format.compression": 6 })
    })
  )

  it("makes a value whose default may be missing an optional key, and one known to have none a required one", () => {
    const settings = settingsOf(20)
    expectTypeOf(settings.Type).toEqualTypeOf<{
      readonly steps?: number
      readonly cfg?: number
      readonly seed: number
    }>()
    assert.isTrue(takes(settings, { cfg: 7, seed: 1 }))
    assert.isFalse(takes(settingsOf(undefined), { cfg: 7, seed: 1 }))
    assert.isTrue(takes(settingsOf(20, { default: 7 }), { seed: 1 }))
  })

  it("refuses every value for an input that takes links, or expands into other inputs", () => {
    const model = Graph.toSchema(Nodes.KSampler.inputs.model)
    expectTypeOf(model).toEqualTypeOf<Schema.Codec<never>>()
    assert.deepStrictEqual(problems(model, "model.safetensors"), [
      { path: [], message: "Expected a link to another node's MODEL output, not a value" }
    ])
    assert.deepStrictEqual(problems(Graph.toSchema(Nodes.ExampleDynamic.inputs.either), "x"), [
      { path: [], message: "Expected a link to another node's IMAGE,MASK output, not a value" }
    ])
    assert.isFalse(takes(Graph.toSchema(Graph.optional(Graph.link("MASK"))), null))
    assert.deepStrictEqual(problems(Graph.toSchema(Nodes.ExampleDynamic.inputs.anything), 1), [
      { path: [], message: "Expected a link to another node's output, not a value" }
    ])
    // What an input `opaque` describes takes, no schema can tell.
    const settings = Graph.toSchema(Graph.opaque("UPSCALE_SETTINGS"))
    expectTypeOf(settings).toEqualTypeOf<Schema.Codec<never>>()
    assert.isFalse(takes(settings, { scale: 2 }))
    // Nor does a link of a value type, or an unread one, take a value.
    const text = Graph.toSchema(Graph.optional(Graph.link("STRING")))
    expectTypeOf(text).toEqualTypeOf<Schema.Codec<never>>()
    assert.deepStrictEqual(problems(text, "a cat"), [
      { path: [], message: "Expected a link to another node's STRING output, not a value" }
    ])
    assert.isFalse(takes(Graph.toSchema(Graph.opaque("INT")), 3))
    const Mixed = Graph.toSchema(
      Graph.node("Mixed", {
        inputs: { text: Graph.link("STRING"), odd: Graph.opaque("INT"), steps: Graph.int() },
        outputs: []
      })
    )
    expectTypeOf(Mixed.Type).toEqualTypeOf<{ readonly steps: number }>()
    assert.deepStrictEqual(Record.keys(Mixed.fields), ["steps"])

    const images = Graph.toSchema(Graph.autogrow(Graph.link("IMAGE"), { names: { prefix: "image", max: 4 } }))
    expectTypeOf(images).toEqualTypeOf<Schema.Codec<never>>()
    assert.deepStrictEqual(problems(images, []), [
      { path: [], message: "Expected the inputs COMFY_AUTOGROW_V3 expands into, given in code, not a value" }
    ])
    assert.isFalse(takes(Graph.toSchema(Graph.dynamicGroup({ strength: Graph.float() })), [{ strength: 1 }]))
    assert.isFalse(takes(Graph.toSchema(Graph.dynamic("COMFY_DYNAMICSLOT_V3")), "x"))
  })

  it("makes a struct of a node class's values, in its order, leaving out its links", () => {
    const KSampler = Graph.toSchema(Nodes.KSampler)
    expectTypeOf(KSampler.Type).toEqualTypeOf<{
      readonly seed?: number
      readonly steps?: number
      readonly cfg?: number
      readonly sampler_name?: "euler" | "euler_ancestral" | "dpmpp_2m"
      readonly scheduler?: "normal" | "karras"
      readonly denoise?: number
    }>()
    assert.deepStrictEqual(Record.keys(KSampler.fields), [
      "seed",
      "steps",
      "cfg",
      "sampler_name",
      "scheduler",
      "denoise"
    ])
    assert.strictEqual(KSampler.ast.annotations?.["title"], "KSampler")

    const ImageScaleBy = Graph.toSchema(Nodes.ImageScaleBy)
    expectTypeOf(ImageScaleBy.Type).toEqualTypeOf<{
      readonly upscale_method?: "nearest-exact" | "bilinear" | "area"
      readonly scale_by?: number
      readonly sharpen?: boolean
    }>()
    assert.strictEqual(ImageScaleBy.ast.annotations?.["title"], "Upscale Image By")
    assert.deepStrictEqual(Record.keys(Graph.toSchema(Nodes.VAEDecode).fields), [])

    const format = Graph.toSchema(SaveAdvanced.inputs.format)
    expectTypeOf(Graph.toSchema(SaveAdvanced).Type).toEqualTypeOf<{
      readonly format: typeof format.Type
      readonly prefix?: string
    }>()
  })

  it.effect("leaves out a value a form left out, which build then gives its default", () =>
    Effect.gen(function* () {
      const Settings = Graph.toSchema(Nodes.KSampler)
      const settings = yield* Schema.decodeEffect(Settings)({ steps: 30, sampler_name: "dpmpp_2m" })
      assert.deepStrictEqual(settings, { steps: 30, sampler_name: "dpmpp_2m" })

      const workflow = Graph.build((graph) => {
        const checkpoint = graph.add(Nodes.CheckpointLoaderSimple, { ckpt_name: "model.safetensors" })
        const prompt = graph.add(Nodes.CLIPTextEncode, { text: "a fox", clip: checkpoint.CLIP })
        const latent = graph.add(Nodes.EmptyLatentImage, {})
        graph.add(Nodes.KSampler, {
          ...settings,
          model: checkpoint.MODEL,
          positive: prompt,
          negative: prompt,
          latent_image: latent
        })
      })
      assert.deepStrictEqual(workflow["4"]?.inputs, {
        model: ["1", 0],
        seed: 0,
        steps: 30,
        cfg: 8,
        sampler_name: "dpmpp_2m",
        scheduler: "normal",
        positive: ["2", 0],
        negative: ["2", 0],
        latent_image: ["3", 0],
        denoise: 1
      })
    })
  )

  it("reports every value a form got wrong, at its field, and asks for one with no default", () => {
    assert.deepStrictEqual(problems(Graph.toSchema(Nodes.KSampler), { steps: 0, cfg: "8", scheduler: "beta" }), [
      { path: ["steps"], message: "Expected a value greater than or equal to 1" },
      { path: ["cfg"], message: "Expected number" },
      { path: ["scheduler"], message: 'Expected "normal" | "karras"' }
    ])
    assert.deepStrictEqual(problems(Graph.toSchema(Nodes.CLIPTextEncode), {}), [
      { path: ["text"], message: "Missing key" }
    ])
    assert.deepStrictEqual(problems(Graph.toSchema(SaveAdvanced), { prefix: 3 }), [
      { path: ["format"], message: "Missing key" },
      { path: ["prefix"], message: "Expected string" }
    ])
  })

  it.effect("keeps an optional DynamicCombo optional", () =>
    Effect.gen(function* () {
      const Switch = Graph.node("Switch", {
        inputs: { mode: Graph.optional(Graph.dynamicCombo({ on: {}, off: {} })) },
        outputs: []
      })
      const schema = Graph.toSchema(Switch)
      expectTypeOf(schema.Type).toEqualTypeOf<{
        readonly mode?: "on" | { readonly on: {} } | "off" | { readonly off: {} }
      }>()
      assert.deepStrictEqual(yield* Schema.decodeEffect(schema)({}), {})
      assert.deepStrictEqual(yield* Schema.decodeEffect(schema)({ mode: "off" }), { mode: "off" })
      assert.isFalse(takes(schema, { mode: "auto" }))
    })
  )
})
