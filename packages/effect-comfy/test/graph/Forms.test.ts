/**
 * `Graph.toSchema`: what a form may hold for an input or for a whole class, as
 * an Effect `Schema`. What needs an output of another node is given in code, so
 * a form has no value for it.
 */
import { assert, describe, expectTypeOf, it } from "@effect/vitest"
import { Array, Effect, Record, Result, Schema, SchemaIssue } from "effect"
import { Graph } from "../../src/graph/index.ts"
import * as Nodes from "../fixtures/nodes.ts"
import { BatchImages, SaveImageAdvanced } from "./dynamicClasses.ts"
import { sent } from "./workflows.ts"

type Problem = readonly [path: ReadonlyArray<unknown>, message: string]

const issuesOf = SchemaIssue.makeFormatterStandardSchemaV1()

/** What a form shows for a value: every problem, each with the path to it. */
const problems = (schema: Schema.Top, value: unknown) =>
  Result.match(Schema.decodeUnknownResult(Schema.toType(schema), { errors: "all" })(value), {
    onSuccess: (): ReadonlyArray<Problem> => [],
    onFailure: ({ issue }) => Array.map(issuesOf(issue).issues, ({ message, path }): Problem => [path ?? [], message])
  })

const { KSampler, ImageScaleBy, ExampleDynamic } = Nodes

/** An option whose values have defaults, one with a value to give, and one that also takes a link. */
const format = Graph.dynamicCombo({
  png: { compression: Graph.int({ default: 6, min: 0, max: 9 }) },
  exr: { bit_depth: Graph.combo(["16-bit", "32-bit"]) },
  webp: { quality: Graph.optional(Graph.int({ min: 1, max: 100 })), mask: Graph.link("MASK") }
})

const Save = Graph.node("Save", {
  inputs: { images: Graph.link("IMAGE"), format, prefix: Graph.optional(Graph.string()) },
  outputs: []
})

describe("The schema of an input", () => {
  it.each<readonly [what: string, input: Graph.Input, values: ReadonlyArray<unknown>]>([
    ["a whole number within its bounds, of any size", KSampler.inputs.seed, [0, 7, 2 ** 60]],
    ["any whole number where it has no bounds", Graph.int(), [-5, 0, 2 ** 65]],
    ["a number within its bounds", KSampler.inputs.denoise, [0, 0.35, 1]],
    ["any text, even none", Nodes.CLIPTextEncode.inputs.text, ["", "a fox"]],
    ["true and false", ImageScaleBy.inputs.sharpen, [true, false]],
    ["a combo's choices", KSampler.inputs.sampler_name, ["euler", "euler_ancestral", "dpmpp_2m"]],
    ["a combo's numbers", Graph.combo([1, 2, 4]), [1, 2, 4]],
    ["a file the server may not have yet", Nodes.LoadImage.inputs.image, ["never-uploaded.png"]],
    ["an option by its key, or with the values it adds", format, ["png", { png: {} }, { png: { compression: 9 } }]],
    ["an option with the value it needs", format, [{ exr: { bit_depth: "32-bit" } }]],
    ["an option whose link is given in code", format, ["webp", { webp: {} }, { webp: { quality: 80 } }]]
  ])("takes %s", (_what, input, values) => {
    const schema = Graph.toSchema(input)
    assert.deepStrictEqual(
      Array.map(values, (value) => problems(schema, value)),
      Array.map(values, () => [])
    )
  })

  it.each<readonly [what: string, input: Graph.Input, value: unknown, message: string]>([
    ["a fraction for a whole number", KSampler.inputs.seed, 2.5, "Expected an integer"],
    ["text for a number", KSampler.inputs.seed, "7", "Expected number"],
    ["less than the minimum", KSampler.inputs.seed, -1, "Expected a value greater than or equal to 0"],
    ["more than the maximum", KSampler.inputs.denoise, 1.5, "Expected a value less than or equal to 1"],
    ["a number that is none", Graph.float(), Number.NaN, "Expected a finite number"],
    ["an endless number", Graph.float(), Number.POSITIVE_INFINITY, "Expected a finite number"],
    ["a number for text", Nodes.CLIPTextEncode.inputs.text, 7, "Expected string"],
    ["text for true or false", ImageScaleBy.inputs.sharpen, "false", "Expected boolean"],
    [
      "what is no choice of a combo",
      KSampler.inputs.sampler_name,
      "lanczos",
      'Expected "euler" | "euler_ancestral" | "dpmpp_2m"'
    ],
    ["a combo's number as text", Graph.combo([1, 2, 4]), "2", "Expected 1 | 2 | 4"],
    ["a number for a file", Nodes.LoadImage.inputs.image, 3, "Expected string"]
  ])("refuses %s", (_what, input, value, message) => {
    assert.deepStrictEqual(problems(Graph.toSchema(input), value), [[[], message]])
  })

  it.each<readonly [what: string, value: unknown]>([
    ["the key alone of an option with a value to give", "exr"],
    ["a key it does not have", "gif"],
    ["a value out of an option's range", { png: { compression: 12 } }],
    ["a value out of the range of one that may be left out", { webp: { quality: 0 } }]
  ])("refuses for a DynamicCombo %s", (_what, value) => {
    assert.isNotEmpty(problems(Graph.toSchema(format), value))
  })

  it("says for each option of a DynamicCombo what a value lacks", () => {
    assert.deepStrictEqual(problems(Graph.toSchema(format), { exr: { bit_depth: "8-bit" } }), [
      [["png"], "Missing key"],
      [["exr", "bit_depth"], 'Expected "16-bit" | "32-bit"'],
      [["webp"], "Missing key"]
    ])
  })

  it.each<readonly [what: string, input: Graph.Input, value: unknown, expected: string]>([
    ["a link", KSampler.inputs.model, "model.safetensors", "a link to another node's MODEL output"],
    ["a link of several types", ExampleDynamic.inputs.either, "x", "a link to another node's IMAGE,MASK output"],
    ["a link of any type", ExampleDynamic.inputs.anything, 1, "a link to another node's output"],
    ["a link that may be left out", Graph.optional(Graph.link("MASK")), null, "a link to another node's MASK output"],
    ["a link of a value's type", Graph.link("STRING"), "a cat", "a link to another node's STRING output"],
    [
      "an input no one can describe",
      Graph.opaque("CROP"),
      { x: 2 },
      "an input given in code, of a kind that could not be read (CROP)"
    ],
    ["one of a value's type", Graph.opaque("INT"), 3, "an input given in code, of a kind that could not be read (INT)"],
    [
      "an Autogrow",
      Graph.autogrow(Graph.link("IMAGE"), { names: { prefix: "image", max: 4 } }),
      [],
      "the inputs COMFY_AUTOGROW_V3 expands into, given in code"
    ],
    [
      "a DynamicGroup",
      Graph.dynamicGroup({ strength: Graph.float() }),
      [{ strength: 1 }],
      "the inputs COMFY_DYNAMICGROUP_V3 expands into, given in code"
    ],
    [
      "a dynamic input of another kind",
      Graph.dynamic("COMFY_DYNAMICSLOT_V3"),
      "x",
      "the inputs COMFY_DYNAMICSLOT_V3 expands into, given in code"
    ]
  ])("takes no value for %s, and says what goes there", (_what, input, value, expected) => {
    assert.deepStrictEqual(problems(Graph.toSchema(input), value), [[[], `Expected ${expected}, not a value`]])
  })

  it.each<readonly [what: string, input: Graph.Input, expected: unknown]>([
    ["a number", KSampler.inputs.steps, 20],
    ["a choice", KSampler.inputs.sampler_name, "euler"],
    ["a switch that is off", ImageScaleBy.inputs.sharpen, false],
    ["none, for a text without one", Nodes.CLIPTextEncode.inputs.text, undefined]
  ])("carries the default ComfyUI gives: %s", (_what, input, expected) => {
    assert.strictEqual(Schema.toJsonSchemaDocument(Graph.toSchema(input)).schema["default"], expected)
  })
})

describe("The schema of a class", () => {
  it.each<readonly [node: Graph.Node, title: string, fields: ReadonlyArray<string>]>([
    [KSampler, "KSampler", ["seed", "steps", "cfg", "sampler_name", "scheduler", "denoise"]],
    [ImageScaleBy, "Upscale Image By", ["upscale_method", "scale_by", "sharpen"]],
    [Nodes.VAEDecode, "VAE Decode", []],
    [Save, "Save", ["format", "prefix"]],
    [
      Graph.node("Mixed", {
        inputs: { text: Graph.link("STRING"), odd: Graph.opaque("INT"), steps: Graph.int() },
        outputs: []
      }),
      "Mixed",
      ["steps"]
    ]
  ])("has the values of $classType in its order, not its links, under its title", (node, title, fields) => {
    const schema = Graph.toSchema(node)
    assert.deepStrictEqual(Record.keys(schema.fields), fields)
    assert.strictEqual(schema.ast.annotations?.["title"], title)
  })

  it("is a JSON Schema with the ranges and defaults of its values", () => {
    const { schema } = Schema.toJsonSchemaDocument(Graph.toSchema(Nodes.EmptyLatentImage))
    assert.deepStrictEqual(schema["properties"], {
      width: { type: "integer", minimum: 16, maximum: 16384, default: 512 },
      height: { type: "integer", minimum: 16, maximum: 16384, default: 512 },
      batch_size: { type: "integer", minimum: 1, maximum: 4096, default: 1 }
    })
  })

  it.each<readonly [what: string, node: Graph.Node, value: unknown, expected: ReadonlyArray<Problem>]>([
    ["nothing where all has a default", KSampler, {}, []],
    ["a value without a default left out", Nodes.CLIPTextEncode, {}, [[["text"], "Missing key"]]],
    [
      "each wrong value, at its field",
      KSampler,
      { steps: 0, cfg: "8", scheduler: "beta" },
      [
        [["steps"], "Expected a value greater than or equal to 1"],
        [["cfg"], "Expected number"],
        [["scheduler"], 'Expected "normal" | "karras"']
      ]
    ],
    [
      "one left out and one wrong",
      Save,
      { prefix: 3 },
      [
        [["format"], "Missing key"],
        [["prefix"], "Expected string"]
      ]
    ]
  ])("reports %s", (_what, node, value, expected) => {
    assert.deepStrictEqual(problems(Graph.toSchema(node), value), expected)
  })

  // Generated code always knows its defaults. A class written by hand may
  // read one from elsewhere, so whether there is one shows when it runs.
  it.each<readonly [what: string, options: Graph.NumberOptions | undefined, expected: ReadonlyArray<Problem>]>([
    ["may be left out with one", { default: 20 }, []],
    ["is asked for without one", { default: undefined }, [[["steps"], "Missing key"]]],
    ["is asked for without options", undefined, [[["steps"], "Missing key"]]]
  ])("reads a default as it runs: a value %s", (_what, options, expected) => {
    const Settings = Graph.node("Settings", { inputs: { steps: Graph.int(options) }, outputs: [] })
    assert.deepStrictEqual(problems(Graph.toSchema(Settings), {}), expected)
  })

  it("lets an optional DynamicCombo be left out", () => {
    const mode = Graph.optional(Graph.dynamicCombo({ on: {}, off: {} }))
    const schema = Graph.toSchema(Graph.node("Switch", { inputs: { mode }, outputs: [] }))
    assert.deepStrictEqual(problems(schema, {}), [])
    assert.deepStrictEqual(problems(schema, { mode: "off" }), [])
    assert.isNotEmpty(problems(schema, { mode: "auto" }))
  })

  it.effect("gives what the class takes, and what a form left out then gets its default", () =>
    Effect.gen(function* () {
      const settings = yield* Schema.decodeEffect(Graph.toSchema(KSampler))({ steps: 30, sampler_name: "dpmpp_2m" })
      const file = yield* Schema.decodeEffect(Graph.toSchema(SaveImageAdvanced))({ format: { png: {} } })
      assert.deepStrictEqual(settings, { steps: 30, sampler_name: "dpmpp_2m" })
      assert.deepStrictEqual(file, { format: { png: {} } })

      const [model, clip, vae] = Nodes.CheckpointLoaderSimple({ ckpt_name: "model.safetensors" })
      const prompt = Nodes.CLIPTextEncode({ text: "a fox", clip })
      const latent = Nodes.EmptyLatentImage()
      const samples = KSampler({ ...settings, model, positive: prompt, negative: prompt, latent_image: latent })
      assert.deepStrictEqual(sent(samples), {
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
      assert.deepStrictEqual(sent(SaveImageAdvanced({ ...file, images: Nodes.VAEDecode({ samples, vae }) })), {
        images: ["5", 0],
        format: "png",
        "format.bit_depth": "8-bit",
        "format.channels": "auto"
      })
    })
  )
})

// Never run: the compiler checks what each schema's values are.
export const typed = () => {
  expectTypeOf(Graph.toSchema(KSampler.inputs.seed)).toEqualTypeOf<Schema.Codec<number>>()
  expectTypeOf(Graph.toSchema(Nodes.LoadImage.inputs.image)).toEqualTypeOf<Schema.Codec<string>>()
  expectTypeOf(Graph.toSchema(KSampler.inputs.sampler_name)).toEqualTypeOf<
    Schema.Codec<"euler" | "euler_ancestral" | "dpmpp_2m">
  >()
  type Format =
    | "png"
    | { readonly png: { readonly compression?: number } }
    | { readonly exr: { readonly bit_depth: "16-bit" | "32-bit" } }
    | "webp"
    | { readonly webp: { readonly quality?: number } }
  expectTypeOf(Graph.toSchema(format).Type).toEqualTypeOf<Format>()

  // No value goes where a link, or what an input expands into, is given in code.
  expectTypeOf(Graph.toSchema(KSampler.inputs.model)).toEqualTypeOf<Schema.Codec<never>>()
  expectTypeOf(Graph.toSchema(Graph.optional(Graph.link("STRING")))).toEqualTypeOf<Schema.Codec<never>>()
  expectTypeOf(Graph.toSchema(Graph.opaque("CROP"))).toEqualTypeOf<Schema.Codec<never>>()
  expectTypeOf(Graph.toSchema(BatchImages.inputs.images)).toEqualTypeOf<Schema.Codec<never>>()

  expectTypeOf(Graph.toSchema(ImageScaleBy).Type).toEqualTypeOf<{
    readonly upscale_method?: "nearest-exact" | "bilinear" | "area"
    readonly scale_by?: number
    readonly sharpen?: boolean
  }>()
  expectTypeOf(Graph.toSchema(Save).Type).toEqualTypeOf<{ readonly format: Format; readonly prefix?: string }>()

  // A default that only running the code tells leaves the choice to the form.
  return (steps: number | undefined) => {
    const Settings = Graph.node("Settings", {
      inputs: { steps: Graph.int({ default: steps }), seed: Graph.int({ default: undefined }) },
      outputs: []
    })
    expectTypeOf(Graph.toSchema(Settings).Type).toEqualTypeOf<{ readonly steps?: number; readonly seed: number }>()
  }
}
