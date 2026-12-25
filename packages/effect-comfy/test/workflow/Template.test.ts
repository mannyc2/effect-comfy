import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, Random, Record, Schema, String } from "effect"
import { type ApiWorkflow, EditorWorkflow, NodeSpec, Template } from "../../src/workflow/index.ts"
import { objectInfo, txt2img, upscale } from "../../src/testing/Samples.ts"

// The fixture is known to decode; a failure there is a broken test, not a result.
const specs = Schema.decodeUnknownEffect(Schema.Record(Schema.String, NodeSpec.NodeDefinition))(objectInfo).pipe(
  Effect.map((definitions) => NodeSpec.fromObjectInfo(definitions)),
  Effect.orDie
)

const make = (workflow: ApiWorkflow.ApiWorkflow, settings?: Template.Settings, options?: Template.MakeOptions) =>
  Effect.flatMap(specs, (all) => Template.make(workflow, all, settings, options))

// The sample's classes and these, given as ComfyUI defines them.
const withClasses = (definitions: Readonly<Record<string, unknown>>) =>
  Effect.gen(function* () {
    const decoded = yield* Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(definitions).pipe(Effect.orDie)
    return { ...(yield* specs), ...NodeSpec.fromObjectInfo(decoded) }
  })

// PrimitiveInt as ComfyUI 0.46.4 defines it (its range, ±(2^63 - 1), as
// JSON reads it): its value's control widget starts at `fixed`.
const primitiveInt = {
  name: "PrimitiveInt",
  input: { required: { value: ["INT", { min: -(2 ** 63), max: 2 ** 63, control_after_generate: "fixed" }] } },
  output: ["INT"]
}

const problemsOf = <A>(effect: Effect.Effect<A, Template.TemplateInvalid>) =>
  Effect.map(Effect.flip(effect), (error) => error.problems)

const parameterAt = (template: Template.Template, address: string) =>
  Array.findFirst(template.parameters, (parameter) => parameter.address === address).pipe(
    Option.getOrElse(() => assert.fail(`no parameter ${address}`))
  )

const inputs = (workflow: Readonly<Record<string, ApiWorkflow.ApiNode>>, node: string) => workflow[node]?.inputs ?? {}

// An image loaded with these inputs, and saved.
const loading = (given: Readonly<Record<string, unknown>>) => ({
  "1": { class_type: "LoadImage", inputs: given },
  "2": { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "x" } }
})

const loadingLatent = (latent: string) => ({
  "1": { class_type: "LoadLatent", inputs: { latent } },
  "2": { class_type: "KeepLatent", inputs: { samples: ["1", 0] } }
})

// A Random that fails the test when anything draws from it.
const unused: Random.Random = {
  nextIntUnsafe: () => assert.fail("drew a random number"),
  nextDoubleUnsafe: () => assert.fail("drew a random number")
}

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
      assert.deepStrictEqual(template.outputs, [{ nodeId: "9", classType: "SaveImage", title: "Save Image" }])
    })
  )

  it.effect("lists optional inputs the workflow leaves out", () =>
    Effect.gen(function* () {
      const template = yield* make({
        "1": { class_type: "LoadImage", inputs: { image: "cat.png" } },
        "2": {
          class_type: "ImageScaleBy",
          inputs: { image: ["1", 0], upscale_method: "area", scale_by: 2 }
        },
        "3": { class_type: "SaveImage", inputs: { images: ["2", 0], filename_prefix: "big" } }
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
          "5": { class_type: "EmptyLatentImage", inputs: { height: 512, batch_size: 1, widht: 640 } },
          "10": { class_type: "UpscaleModelLoader", inputs: { model_name: "4x.pth" } },
          "11": "not a node"
        })
      )
      assert.deepStrictEqual(problems, [
        { _tag: "MalformedNode", nodeId: "11", message: "Expected object" },
        { _tag: "UnknownInput", nodeId: "5", classType: "EmptyLatentImage", input: "widht", closest: ["width"] },
        { _tag: "UnknownNodeClass", nodeId: "10", classType: "UpscaleModelLoader" },
        {
          _tag: "UnknownChoice",
          name: "4.ckpt_name",
          address: "4.ckpt_name",
          value: "missing.safetensors",
          choices: { _tag: "All", choices: ["sd_xl_base_1.0.safetensors", "v1-5-pruned-emaonly.safetensors"] }
        }
      ])
      const message = new Template.TemplateInvalid({ problems }).message
      assert.include(message, `Node 5 sets "widht", which EmptyLatentImage does not have. Did you mean "width"?`)
      assert.include(message, `"4.ckpt_name" (4.ckpt_name)`)
    })
  )

  it.effect("finds links to missing nodes and nodes that feed each other in a loop", () =>
    Effect.gen(function* () {
      const problems = yield* problemsOf(
        make({
          "1": { class_type: "LoadImage", inputs: { image: "cat.png" } },
          "2": { class_type: "ImageScaleBy", inputs: { image: ["3", 0], upscale_method: "area", scale_by: 2 } },
          "3": { class_type: "ImageScaleBy", inputs: { image: ["2", 0], upscale_method: "area", scale_by: 2 } },
          "4": { class_type: "ImageScaleBy", inputs: { image: ["4", 0], upscale_method: "area", scale_by: 2 } },
          "5": { class_type: "SaveImage", inputs: { images: ["9", 0], filename_prefix: "x" } },
          "6": { class_type: "SaveImage", inputs: { images: ["3", 0], filename_prefix: "y" } },
          "7": { class_type: "SaveImage", inputs: { images: ["4", 0], filename_prefix: "z" } },
          // No output node reads this loop, so ComfyUI never runs it.
          "8": { class_type: "ImageScaleBy", inputs: { image: ["8", 0], upscale_method: "area", scale_by: 2 } }
        })
      )
      assert.deepStrictEqual(problems, [
        { _tag: "MissingSource", nodeId: "5", input: "images", source: "9" },
        { _tag: "Loop", nodes: ["2", "3"] },
        { _tag: "Loop", nodes: ["4"] }
      ])
      assert.strictEqual(
        Template.describeProblem(problems[2] ?? assert.fail("no loop")),
        "Node 4 feeds itself in a loop, which ComfyUI cannot run. Remove one of the links."
      )
    })
  )

  // Only a link to a missing node was checked, so ComfyUI was the first to
  // refuse these, once the prompt was queued: a list it reads as a link
  // that is none, an output the source's class lacks, and a required input
  // linked to nothing on a node it runs.
  it.effect("finds lists that are no link, links to outputs that are not there, and inputs left unlinked", () =>
    Effect.gen(function* () {
      const scale = { upscale_method: "area", scale_by: 2 }
      const problems = yield* problemsOf(
        make({
          "1": { class_type: "LoadImage", inputs: { image: "cat.png" } },
          "2": { class_type: "ImageScaleBy", inputs: { ...scale, image: [1, 0] } },
          "3": { class_type: "ImageScaleBy", inputs: { ...scale, image: ["1", 0.5] } },
          "4": { class_type: "ImageScaleBy", inputs: { ...scale, image: ["1", -1] } },
          "5": { class_type: "ImageScaleBy", inputs: { ...scale, image: ["1", 0, 1] } },
          "6": { class_type: "ImageScaleBy", inputs: { ...scale, image: ["1", 2] } },
          "7": { class_type: "ImageScaleBy", inputs: scale },
          "8": { class_type: "SaveImage", inputs: { images: ["7", 0], filename_prefix: "x" } },
          "9": { class_type: "SaveImage", inputs: { filename_prefix: "y" } },
          // No output node reads these, so ComfyUI never runs them.
          "10": { class_type: "ImageScaleBy", inputs: scale },
          "11": { class_type: "ImageScaleBy", inputs: { ...scale, image: ["1", 2] } },
          "12": { class_type: "ImageScaleBy", inputs: { ...scale, image: ["99", 0] } },
          "13": { class_type: "ImageScaleBy", inputs: { ...scale, image: [1, 0] } },
          ...Record.fromIterableWith(["2", "3", "4", "5", "6"], (node) => [
            `save${node}`,
            { class_type: "SaveImage", inputs: { images: [node, 0], filename_prefix: node } }
          ])
        })
      )
      assert.deepStrictEqual(problems, [
        { _tag: "MalformedLink", nodeId: "2", input: "image" },
        { _tag: "MalformedLink", nodeId: "3", input: "image" },
        { _tag: "MalformedLink", nodeId: "4", input: "image" },
        { _tag: "MalformedLink", nodeId: "5", input: "image" },
        {
          _tag: "MissingOutput",
          nodeId: "6",
          input: "image",
          source: "1",
          sourceClass: "LoadImage",
          slot: 2,
          outputs: 2
        },
        { _tag: "MissingInput", nodeId: "7", classType: "ImageScaleBy", input: "image" },
        { _tag: "MissingInput", nodeId: "9", classType: "SaveImage", input: "images" }
      ])
      assert.strictEqual(
        Template.describeProblem(problems[4] ?? assert.fail("no missing output")),
        "Node 6's image is linked to output 2 of node 1 (LoadImage), which has outputs 0 to 1. Link it to an output that is there."
      )
    })
  )

  // ComfyUI checks only what the targeted outputs read, so a partial run is
  // not refused for a broken link on a branch it leaves out.
  it.effect("checks the links of only the nodes a targeted output reads from", () =>
    Effect.gen(function* () {
      const scale = { upscale_method: "area", scale_by: 2 }
      const workflow = {
        "1": { class_type: "LoadImage", inputs: { image: "cat.png" } },
        "2": {
          class_type: "SaveImage",
          inputs: { images: ["1", 0], filename_prefix: "whole" },
          _meta: { title: "Whole" }
        },
        "3": { class_type: "ImageScaleBy", inputs: { ...scale, image: ["1", 7] } },
        "4": {
          class_type: "SaveImage",
          inputs: { images: ["3", 0], filename_prefix: "scaled" },
          _meta: { title: "Scaled" }
        }
      }
      const whole = yield* make(workflow, undefined, { outputs: ["Whole"] })
      assert.deepStrictEqual(
        Array.map(whole.outputs, ({ nodeId }) => nodeId),
        ["2", "4"]
      )
      const missingOutput = { nodeId: "3", input: "image", source: "1", sourceClass: "LoadImage", slot: 7, outputs: 2 }
      assert.deepStrictEqual(yield* problemsOf(make(workflow, undefined, { outputs: ["Scaled"] })), [
        { _tag: "MissingOutput", ...missingOutput }
      ])
      // Without targets every output is checked, and a broken link on one of
      // them is still refused.
      assert.deepStrictEqual(yield* problemsOf(make(workflow)), [{ _tag: "MissingOutput", ...missingOutput }])
    })
  )

  // ComfyUI refuses a workflow with no output node ("Prompt has no outputs"),
  // which `make` passed.
  it.effect("refuses a workflow with no output node, unless a node it cannot read may be one", () =>
    Effect.gen(function* () {
      const scaled = {
        "1": { class_type: "LoadImage", inputs: { image: "cat.png" } },
        "2": { class_type: "ImageScaleBy", inputs: { image: ["1", 0], upscale_method: "area", scale_by: 2 } }
      }
      assert.deepStrictEqual(yield* problemsOf(make(scaled)), [{ _tag: "NoOutputNode" }])
      assert.deepStrictEqual(yield* problemsOf(make({})), [{ _tag: "NoOutputNode" }])
      // A node of a class the server does not have, or an entry that is no
      // node, may be the output node.
      const unknown = yield* problemsOf(
        make({ ...scaled, "3": { class_type: "SaveImageWebsocket", inputs: { images: ["2", 0] } } })
      )
      assert.deepStrictEqual(unknown, [{ _tag: "UnknownNodeClass", nodeId: "3", classType: "SaveImageWebsocket" }])
      const malformed = yield* problemsOf(make({ ...scaled, "3": { class_type: "SaveImage", inputs: "images" } }))
      assert.deepStrictEqual(
        Array.map(malformed, (problem) => Template.Problem.guards.MalformedNode(problem) && problem.nodeId),
        ["3"]
      )
    })
  )

  // ComfyUI runs each output node that misses no required link, on itself or
  // on a node it reads from, reports the others when the workflow is queued,
  // and refuses the workflow only when every output node misses one.
  it.effect("refuses a required link left out only when every output node misses one", () =>
    Effect.gen(function* () {
      const workflow = {
        "1": { class_type: "LoadImage", inputs: { image: "cat.png" } },
        "2": { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "whole" } },
        "3": { class_type: "ImageScaleBy", inputs: { upscale_method: "area", scale_by: 2 } },
        "4": { class_type: "SaveImage", inputs: { images: ["3", 0], filename_prefix: "scaled" } }
      }
      const template = yield* make(workflow)
      assert.deepStrictEqual(
        Array.map(template.outputs, ({ nodeId }) => nodeId),
        ["2", "4"]
      )
      const problems = yield* problemsOf(
        make({ ...workflow, "2": { class_type: "SaveImage", inputs: { filename_prefix: "whole" } } })
      )
      assert.deepStrictEqual(problems, [
        { _tag: "MissingInput", nodeId: "2", classType: "SaveImage", input: "images" },
        { _tag: "MissingInput", nodeId: "3", classType: "ImageScaleBy", input: "image" }
      ])
    })
  )

  // An output node whose own branch has a broken link, a loop, or an unknown
  // class cannot run either, so it must not hide another output's MissingInput.
  it.effect("does not treat an output with a broken link, loop, or unknown class as complete", () =>
    Effect.gen(function* () {
      const brokenScale = {
        "1": { class_type: "ImageScaleBy", inputs: { upscale_method: "area", scale_by: 2 } },
        "2": { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "a" } }
      }
      const withMissingSource = yield* problemsOf(
        make({
          ...brokenScale,
          "3": { class_type: "SaveImage", inputs: { images: ["99", 0], filename_prefix: "b" } }
        })
      )
      assert.deepStrictEqual(withMissingSource, [
        { _tag: "MissingSource", nodeId: "3", input: "images", source: "99" },
        { _tag: "MissingInput", nodeId: "1", classType: "ImageScaleBy", input: "image" }
      ])

      const withMalformed = yield* problemsOf(
        make({
          ...brokenScale,
          "3": { class_type: "SaveImage", inputs: { images: [1, 0], filename_prefix: "b" } }
        })
      )
      assert.deepStrictEqual(withMalformed, [
        { _tag: "MalformedLink", nodeId: "3", input: "images" },
        { _tag: "MissingInput", nodeId: "1", classType: "ImageScaleBy", input: "image" }
      ])

      const withMissingOutput = yield* problemsOf(
        make({
          ...brokenScale,
          "3": { class_type: "LoadImage", inputs: { image: "cat.png" } },
          "4": { class_type: "SaveImage", inputs: { images: ["3", 5], filename_prefix: "b" } }
        })
      )
      assert.deepStrictEqual(withMissingOutput, [
        {
          _tag: "MissingOutput",
          nodeId: "4",
          input: "images",
          source: "3",
          sourceClass: "LoadImage",
          slot: 5,
          outputs: 2
        },
        { _tag: "MissingInput", nodeId: "1", classType: "ImageScaleBy", input: "image" }
      ])

      const withLoop = yield* problemsOf(
        make({
          ...brokenScale,
          "3": { class_type: "ImageScaleBy", inputs: { image: ["3", 0], upscale_method: "area", scale_by: 2 } },
          "4": { class_type: "SaveImage", inputs: { images: ["3", 0], filename_prefix: "b" } }
        })
      )
      assert.deepStrictEqual(withLoop, [
        { _tag: "MissingInput", nodeId: "1", classType: "ImageScaleBy", input: "image" },
        { _tag: "Loop", nodes: ["3"] }
      ])

      const withUnknownClass = yield* problemsOf(
        make({
          ...brokenScale,
          "3": { class_type: "CustomImage", inputs: {} },
          "4": { class_type: "SaveImage", inputs: { images: ["3", 0], filename_prefix: "b" } }
        })
      )
      assert.deepStrictEqual(withUnknownClass, [
        { _tag: "UnknownNodeClass", nodeId: "3", classType: "CustomImage" },
        { _tag: "MissingInput", nodeId: "1", classType: "ImageScaleBy", input: "image" }
      ])
    })
  )

  it.effect("checks MakeOptions.outputs against targeted output nodes while listing every output", () =>
    Effect.gen(function* () {
      const workflow = {
        "1": { class_type: "LoadImage", inputs: { image: "cat.png" } },
        "2": {
          class_type: "SaveImage",
          inputs: { images: ["1", 0], filename_prefix: "whole" },
          _meta: { title: "Whole" }
        },
        "3": { class_type: "ImageScaleBy", inputs: { upscale_method: "area", scale_by: 2 } },
        "4": {
          class_type: "SaveImage",
          inputs: { images: ["3", 0], filename_prefix: "scaled" },
          _meta: { title: "Scaled" }
        }
      }

      // Targeting only the complete output succeeds, while template.outputs keeps all outputs.
      const onlyComplete = yield* make(workflow, undefined, { outputs: ["Whole"] })
      assert.deepStrictEqual(
        Array.map(onlyComplete.outputs, ({ nodeId }) => nodeId),
        ["2", "4"]
      )

      // Targeting only the incomplete output reports MissingInput.
      assert.deepStrictEqual(yield* problemsOf(make(workflow, undefined, { outputs: ["Scaled"] })), [
        { _tag: "MissingInput", nodeId: "3", classType: "ImageScaleBy", input: "image" }
      ])

      // Targeting both succeeds because at least one targeted output is complete.
      const both = yield* make(workflow, undefined, { outputs: ["Whole", "Scaled"] })
      assert.deepStrictEqual(
        Array.map(both.outputs, ({ nodeId }) => nodeId),
        ["2", "4"]
      )

      // An empty target list always fails with NoOutputNode and skips MissingInput.
      assert.deepStrictEqual(yield* problemsOf(make(workflow, undefined, { outputs: [] })), [{ _tag: "NoOutputNode" }])
      assert.deepStrictEqual(
        yield* problemsOf(
          make(
            {
              "3": { class_type: "ImageScaleBy", inputs: { upscale_method: "area", scale_by: 2 } },
              "4": { class_type: "SaveImage", inputs: { images: ["3", 0], filename_prefix: "scaled" } }
            },
            undefined,
            { outputs: [] }
          )
        ),
        [{ _tag: "NoOutputNode" }]
      )

      // UnknownOutput is reported in one pass alongside value errors, without redundant NoOutputNode or MissingInput.
      const badValueAndOutput = yield* problemsOf(
        make(
          {
            ...workflow,
            "3": { class_type: "ImageScaleBy", inputs: { upscale_method: "area", scale_by: 100 } }
          },
          undefined,
          { outputs: ["Whol"] }
        )
      )
      assert.deepStrictEqual(badValueAndOutput, [
        { _tag: "UnknownOutput", name: "Whol", closest: ["Whole"] },
        {
          _tag: "BadValue",
          name: "3.scale_by",
          address: "3.scale_by",
          message: "Expected a value less than or equal to 8"
        }
      ])

      // UnknownOutput is suppressed while a node class is unknown, but AmbiguousName is kept.
      const withUnknownClass = yield* problemsOf(
        make(
          {
            ...workflow,
            "5": {
              class_type: "SaveImage",
              inputs: { images: ["1", 0], filename_prefix: "dup" },
              _meta: { title: "Whole" }
            },
            "6": { class_type: "MissingOutputClass", inputs: {} }
          },
          undefined,
          { outputs: ["Missing", "Whole"] }
        )
      )
      assert.deepStrictEqual(withUnknownClass, [
        { _tag: "UnknownNodeClass", nodeId: "6", classType: "MissingOutputClass" },
        { _tag: "AmbiguousName", name: "Whole", candidates: ["2", "5"] }
      ])
    })
  )

  it.effect("recognizes the editor's format, as EditorWorkflow does, also without links", () =>
    Effect.gen(function* () {
      for (const workflow of [{ nodes: [], links: [], version: 0.4 }, { nodes: [] }]) {
        assert.isTrue(EditorWorkflow.isEditorFormat(workflow))
        assert.deepStrictEqual(yield* problemsOf(make(workflow)), [{ _tag: "EditorFormat" }])
      }
    })
  )

  it.effect("carries an input that its class does not declare, unless it reads as one the node leaves out", () =>
    Effect.gen(function* () {
      // An older editor's upload button, a button of a script, and a second
      // `image` of a class that takes any.
      const extra = { upload: "image", "Open in editor": null, image_2: "cat.png" }
      const template = yield* make(loading({ image: "dog.png", ...extra }))
      assert.deepStrictEqual(inputs(yield* Template.apply(template, {}), "1"), { image: "dog.png", ...extra })
      assert.deepStrictEqual(yield* problemsOf(Template.apply(template, { "1.image_2": "dog.png" })), [
        Template.Problem.cases.NotSettable.make({
          name: "1.image_2",
          address: "1.image_2",
          reason: "the server does not say what values it takes"
        })
      ])
    })
  )

  it.effect("takes a file in a folder under the input folder, or of another folder, which no list holds", () =>
    Effect.gen(function* () {
      const template = yield* make(loading({ image: "dog.png" }))
      for (const file of [
        "pasted/image.png",
        "a\\b.png",
        "ComfyUI_00001_.png [output]",
        "x.png [temp]",
        "cat.png [input]"
      ]) {
        const read = yield* make(loading({ image: file }))
        assert.strictEqual(parameterAt(read, "1.image").value, file)
        assert.strictEqual(inputs(yield* Template.apply(template, { "1.image": file }), "1")["image"], file)
      }
      for (const file of ["bird.png", "bird.png [input]"]) {
        const [problem] = yield* problemsOf(Template.apply(template, { "1.image": file }))
        assert.isTrue(problem !== undefined && Template.Problem.guards.UnknownChoice(problem), file)
      }

      // LoadLatent, whose definition has no upload option, and a model list,
      // whose names ComfyUI looks up in the list alone.
      const all = yield* withClasses({
        LoadLatent: { name: "LoadLatent", input: { required: { latent: [["a.latent"]] } }, output: ["LATENT"] },
        KeepLatent: { name: "KeepLatent", input: { required: { samples: ["LATENT"] } }, output: [], output_node: true }
      })
      const saved = "latents/ComfyUI_00001_.latent [output]"
      assert.strictEqual(parameterAt(yield* Template.make(loadingLatent(saved), all), "1.latent").value, saved)
      assert.lengthOf(yield* problemsOf(Template.make(loadingLatent("b.latent"), all)), 1)
      assert.lengthOf(
        yield* problemsOf(
          make({
            ...txt2img,
            "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "xl/other.safetensors" } }
          })
        ),
        1
      )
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

  it.effect(
    "offers the Autogrow copies a workflow sets, requires the first min, and refuses a name it does not grow",
    () =>
      Effect.gen(function* () {
        // Made-up classes: up to three weights, the first required, as ComfyUI
        // writes an Autogrow of widgets; and BatchImagesNode's images.
        const grown = yield* Schema.decodeEffect(Schema.Record(Schema.String, NodeSpec.NodeDefinition))({
          Mix: {
            name: "Mix",
            display_name: "Mix",
            category: "testing",
            python_module: "custom_nodes.example",
            output_node: true,
            input: {
              required: {
                weights: [
                  "COMFY_AUTOGROW_V3",
                  {
                    template: {
                      input: { required: { weight: ["FLOAT", { default: 0, min: 0, max: 1, forceInput: true }] } },
                      prefix: "weight",
                      min: 1,
                      max: 3
                    }
                  }
                ]
              }
            },
            input_order: { required: ["weights"] },
            output: [],
            output_is_list: []
          },
          Batch: {
            name: "Batch",
            display_name: "Batch",
            category: "testing",
            python_module: "custom_nodes.example",
            output_node: true,
            input: {
              required: {
                images: [
                  "COMFY_AUTOGROW_V3",
                  { template: { input: { required: { image: ["IMAGE", {}] } }, prefix: "image", min: 2, max: 50 } }
                ]
              }
            },
            input_order: { required: ["images"] },
            output: [],
            output_is_list: []
          }
        }).pipe(Effect.orDie)
        const all = { ...(yield* specs), ...NodeSpec.fromObjectInfo(grown) }
        const template = yield* Template.make(
          { "1": { class_type: "Mix", inputs: { "weights.weight0": 0.5, "weights.weight2": 0.25 } } },
          all
        )
        // The copies it sets, not all three it could grow.
        assert.deepStrictEqual(
          Array.map(template.parameters, (parameter) => [parameter.address, parameter.required, parameter.value]),
          [
            ["1.weights.weight0", true, 0.5],
            ["1.weights.weight2", false, 0.25]
          ]
        )
        const tooHigh = yield* problemsOf(Template.apply(template, { "1.weights.weight2": 2 }))
        assert.isTrue(
          tooHigh.length === 1 && Array.every(tooHigh, (problem) => Template.Problem.guards.BadValue(problem))
        )
        assert.deepStrictEqual(
          yield* problemsOf(
            Template.make(
              { "1": { class_type: "Mix", inputs: { "weights.weight0": 0.5, "weights.weight3": 1, "weights.w1": 1 } } },
              all
            )
          ),
          [
            // Past `max`, and a name it does not grow: ComfyUI reads neither.
            Template.Problem.cases.UnknownInput.make({ nodeId: "1", classType: "Mix", input: "weights.weight3" }),
            Template.Problem.cases.UnknownInput.make({ nodeId: "1", classType: "Mix", input: "weights.w1" })
          ]
        )
        assert.deepStrictEqual(
          yield* problemsOf(
            Template.make(
              {
                "1": { class_type: "LoadImage", inputs: { image: "dog.png" } },
                "2": { class_type: "Batch", inputs: { "images.image0": ["1", 0] } }
              },
              all
            )
          ),
          // The second of the two it requires, as ComfyUI reports it.
          [Template.Problem.cases.MissingInput.make({ nodeId: "2", classType: "Batch", input: "images.image1" })]
        )
      })
  )

  it.effect("keeps a DynamicCombo unsettable, since switching its option is not supported", () =>
    Effect.gen(function* () {
      // A made-up class whose `mode` adds `mode.steps` or `mode.passes`.
      const pick = yield* Schema.decodeEffect(Schema.Record(Schema.String, NodeSpec.NodeDefinition))({
        Pick: {
          name: "Pick",
          display_name: "Pick",
          category: "testing",
          python_module: "custom_nodes.example",
          output_node: true,
          input: {
            required: {
              mode: [
                "COMFY_DYNAMICCOMBO_V3",
                {
                  options: [
                    { key: "fast", inputs: { required: { steps: ["INT", { default: 4, min: 1 }] } } },
                    { key: "slow", inputs: { required: { passes: ["INT", { default: 2, min: 1 }] } } }
                  ]
                }
              ]
            }
          },
          input_order: { required: ["mode"] },
          output: [],
          output_is_list: []
        }
      }).pipe(Effect.orDie)
      const all = { ...(yield* specs), ...NodeSpec.fromObjectInfo(pick) }
      const template = yield* Template.make(
        { "1": { class_type: "Pick", inputs: { mode: "fast", "mode.steps": 4 } } },
        all
      )
      assert.isFalse(Array.some(template.parameters, (parameter) => parameter.address === "1.mode"))
      const problems = yield* problemsOf(Template.apply(template, { "1.mode": "slow" }))
      assert.deepStrictEqual(problems, [
        Template.Problem.cases.NotSettable.make({
          name: "1.mode",
          address: "1.mode",
          reason: "it chooses which other inputs the node has, which a template cannot change yet"
        })
      ])
    })
  )

  // The inputs of a DynamicCombo's option were no parameters: they could not
  // be set ("it takes a connection"), their values were not checked, and
  // randomizeSeeds left their seeds alone.
  it.effect("sets, checks and draws the inputs of the option a DynamicCombo holds, and checks its key", () =>
    Effect.gen(function* () {
      // A made-up class whose `mode` adds a step count and a seed, or a
      // `codec` that is a DynamicCombo too.
      const all = yield* withClasses({
        Pick: {
          name: "Pick",
          input: {
            required: {
              mode: [
                "COMFY_DYNAMICCOMBO_V3",
                {
                  options: [
                    {
                      key: "fast",
                      inputs: {
                        required: {
                          steps: ["INT", { default: 4, min: 1 }],
                          seed: ["INT", { min: 0, max: 2 ** 32, control_after_generate: true }]
                        }
                      }
                    },
                    {
                      key: "encode",
                      inputs: {
                        required: {
                          codec: [
                            "COMFY_DYNAMICCOMBO_V3",
                            { options: [{ key: "h264", inputs: { optional: { crf: ["INT", { min: 0, max: 51 }] } } }] }
                          ]
                        }
                      }
                    }
                  ]
                }
              ]
            }
          },
          output: [],
          output_node: true
        }
      })
      const fast = yield* Template.make(
        { "1": { class_type: "Pick", inputs: { mode: "fast", "mode.steps": 4, "mode.seed": 7 } } },
        all
      )
      assert.deepStrictEqual(
        Array.map(fast.parameters, (parameter) => parameter.address),
        ["1.mode.steps", "1.mode.seed"]
      )
      assert.deepStrictEqual(inputs(yield* Template.apply(fast, { "1.mode.steps": 8 }), "1"), {
        mode: "fast",
        "mode.steps": 8,
        "mode.seed": 7
      })
      assert.deepStrictEqual(
        Array.map(
          yield* problemsOf(Template.apply(fast, { "1.mode.steps": 0 })),
          (problem) => Template.Problem.guards.BadValue(problem) && problem.address
        ),
        ["1.mode.steps"]
      )
      const drawn = yield* Template.apply(fast, {}, { randomizeSeeds: true }).pipe(Random.withSeed("test"))
      assert.notStrictEqual(inputs(drawn, "1")["mode.seed"], 7)
      assert.strictEqual(inputs(drawn, "1")["mode.steps"], 4)

      const encode = yield* Template.make(
        { "1": { class_type: "Pick", inputs: { mode: "encode", "mode.codec": "h264", "mode.codec.crf": 23 } } },
        all
      )
      assert.deepStrictEqual(
        Array.map(encode.parameters, (parameter) => parameter.address),
        ["1.mode.codec.crf"]
      )

      const problems = yield* problemsOf(
        Template.make(
          {
            "1": { class_type: "Pick", inputs: { mode: "fast", "mode.steps": 0, "mode.seed": 7 } },
            "2": { class_type: "Pick", inputs: { mode: "medium" } },
            "3": { class_type: "Pick", inputs: { mode: "encode", "mode.codec": "h265" } }
          },
          all
        )
      )
      assert.deepStrictEqual(
        Array.map(problems, (problem) => Template.describeProblem(problem)),
        [
          '"2.mode" (2.mode) is "medium", which is not one of the server\'s choices for it. Use one of its choices: "fast" or "encode".',
          '"3.mode.codec" (3.mode.codec) is "h265", which is not one of the server\'s choices for it. Did you mean "h264"?',
          '"1.mode.steps" (1.mode.steps): Expected a value greater than or equal to 1. Give it a value the input takes.'
        ]
      )
    })
  )

  it.effect("reports an omitted required DynamicCombo as MissingInput, and allows an optional one", () =>
    Effect.gen(function* () {
      const all = yield* withClasses({
        ComboNode: {
          name: "ComboNode",
          input: {
            required: {
              mode: [
                "COMFY_DYNAMICCOMBO_V3",
                {
                  options: [
                    {
                      key: "nested",
                      inputs: {
                        required: {
                          codec: ["COMFY_DYNAMICCOMBO_V3", { options: [{ key: "h264", inputs: {} }] }]
                        }
                      }
                    },
                    { key: "plain", inputs: {} }
                  ]
                }
              ]
            },
            optional: {
              extra: ["COMFY_DYNAMICCOMBO_V3", { options: [{ key: "on", inputs: {} }] }]
            }
          },
          output: [],
          output_node: true
        }
      })
      assert.deepStrictEqual(yield* problemsOf(Template.make({ "1": { class_type: "ComboNode", inputs: {} } }, all)), [
        { _tag: "MissingInput", nodeId: "1", classType: "ComboNode", input: "mode" }
      ])
      assert.deepStrictEqual(
        yield* problemsOf(Template.make({ "1": { class_type: "ComboNode", inputs: { mode: "nested" } } }, all)),
        [{ _tag: "MissingInput", nodeId: "1", classType: "ComboNode", input: "mode.codec" }]
      )
      const optionalOmitted = yield* Template.make({ "1": { class_type: "ComboNode", inputs: { mode: "plain" } } }, all)
      assert.deepStrictEqual(optionalOmitted.parameters, [])
    })
  )

  it.effect("expands, checks and sets DynamicGroup rows past min and when min is zero", () =>
    Effect.gen(function* () {
      const all = yield* withClasses({
        LoadLoras: {
          name: "LoadLoras",
          input: {
            required: {
              loras: [
                "COMFY_DYNAMICGROUP_V3",
                {
                  min: 1,
                  template: {
                    required: {
                      lora_name: ["COMBO", { options: ["a.safetensors", "b.safetensors"] }],
                      strength: ["FLOAT", { default: 1, min: -10, max: 10 }]
                    },
                    optional: {
                      mode: [
                        "COMFY_DYNAMICCOMBO_V3",
                        { options: [{ key: "clip", inputs: { required: { scale: ["FLOAT", { min: 0, max: 2 }] } } }] }
                      ]
                    }
                  }
                }
              ]
            }
          },
          output: [],
          output_node: true
        },
        ZeroGroup: {
          name: "ZeroGroup",
          input: {
            required: {
              items: [
                "COMFY_DYNAMICGROUP_V3",
                {
                  min: 0,
                  template: {
                    required: { label: ["STRING", { default: "" }], weight: ["INT", { min: 1, max: 10 }] }
                  }
                }
              ]
            }
          },
          output: [],
          output_node: true
        }
      })

      // Two rows past min=1: both rows (and nested DynamicCombo inside row 1) are exposed and settable.
      const twoRows = yield* Template.make(
        {
          "1": {
            class_type: "LoadLoras",
            inputs: {
              "loras.0.lora_name": "a.safetensors",
              "loras.0.strength": 1,
              "loras.1.lora_name": "b.safetensors",
              "loras.1.strength": 0.5,
              "loras.1.mode": "clip",
              "loras.1.mode.scale": 1.25
            }
          }
        },
        all
      )
      assert.deepStrictEqual(
        Array.map(twoRows.parameters, (parameter) => parameter.address),
        [
          "1.loras.0.lora_name",
          "1.loras.0.strength",
          "1.loras.1.lora_name",
          "1.loras.1.strength",
          "1.loras.1.mode.scale"
        ]
      )
      const applied = yield* Template.apply(twoRows, { "1.loras.1.strength": 0.75, "1.loras.1.mode.scale": 1.5 })
      assert.strictEqual(inputs(applied, "1")["loras.1.strength"], 0.75)
      assert.strictEqual(inputs(applied, "1")["loras.1.mode.scale"], 1.5)

      // Invalid choice and out-of-range value on row 1 (past min) are caught by make.
      const badRow = yield* problemsOf(
        Template.make(
          {
            "1": {
              class_type: "LoadLoras",
              inputs: {
                "loras.0.lora_name": "a.safetensors",
                "loras.0.strength": 1,
                "loras.1.lora_name": "missing.safetensors",
                "loras.1.strength": 99
              }
            }
          },
          all
        )
      )
      assert.deepStrictEqual(
        Array.map(badRow, (problem) => Template.describeProblem(problem)),
        [
          '"1.loras.1.lora_name" (1.loras.1.lora_name) is "missing.safetensors", which is not one of the server\'s choices for it. Use one of its choices: "a.safetensors" or "b.safetensors".',
          '"1.loras.1.strength" (1.loras.1.strength): Expected a value less than or equal to 10. Give it a value the input takes.'
        ]
      )

      // DynamicGroup with min=0: 0 rows exposes nothing and requires nothing; 2 rows exposes and checks both.
      const zeroRows = yield* Template.make({ "1": { class_type: "ZeroGroup", inputs: {} } }, all)
      assert.deepStrictEqual(zeroRows.parameters, [])
      assert.deepStrictEqual(yield* Template.apply(zeroRows, {}), zeroRows.workflow)

      const populatedZero = yield* Template.make(
        {
          "1": {
            class_type: "ZeroGroup",
            inputs: { "items.0.label": "first", "items.0.weight": 2, "items.1.label": "second", "items.1.weight": 5 }
          }
        },
        all
      )
      assert.deepStrictEqual(
        Array.map(populatedZero.parameters, (parameter) => parameter.address),
        ["1.items.0.label", "1.items.0.weight", "1.items.1.label", "1.items.1.weight"]
      )
      const badZero = yield* problemsOf(
        Template.make(
          { "1": { class_type: "ZeroGroup", inputs: { "items.0.label": "first", "items.0.weight": 0 } } },
          all
        )
      )
      assert.deepStrictEqual(
        Array.map(badZero, (problem) => Template.Problem.guards.BadValue(problem) && problem.address),
        ["1.items.0.weight"]
      )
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

  it.effect("gives a name once that the settings only describe", () =>
    Effect.gen(function* () {
      const template = yield* make(txt2img, {
        params: { "Positive.text": { input: "6.text", description: "What to draw" } }
      })
      const prompt = parameterAt(template, "6.text")
      assert.deepStrictEqual(prompt.names, ["Positive.text"])
      assert.strictEqual(prompt.description, "What to draw")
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
        { _tag: "UnknownName", name: "Positive.txt", closest: ["Positive.text"] },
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

  it.effect("does not check a file an upload replaces, by whatever name, and checks the rest", () =>
    Effect.gen(function* () {
      // Saved on a server that had other files and upscale methods.
      const elsewhere = {
        ...upscale,
        "1": { class_type: "LoadImage", inputs: { image: "bird.png" }, _meta: { title: "Photo" } }
      }
      const problems = yield* problemsOf(
        make(
          {
            ...elsewhere,
            "2": { class_type: "ImageScaleBy", inputs: { image: ["1", 0], upscale_method: "sinc", scale_by: 2 } }
          },
          undefined,
          { uploading: ["Photo.image", "2.upscale_method"] }
        )
      )
      // An upload to an input that takes none replaces nothing: `apply` reports it.
      assert.deepStrictEqual(
        Array.map(problems, (problem) => Template.Problem.guards.UnknownChoice(problem) && problem.address),
        ["2.upscale_method"]
      )
      assert.lengthOf(yield* problemsOf(make(elsewhere)), 1)
      const declared = yield* make(
        elsewhere,
        { params: { photo: { input: "1.image", default: "fish.png" } } },
        { uploading: ["photo"] }
      )
      assert.strictEqual(inputs(declared.workflow, "1")["image"], "fish.png")
    })
  )
})

const unknownChoice = (value: NodeSpec.Choice, choices: Template.Choices) =>
  Template.describeProblem(
    Template.Problem.cases.UnknownChoice.make({ name: "sampler", address: "3.sampler_name", value, choices })
  )

describe("Template.describeProblem", () => {
  // Keyed by tag, so a new kind of problem does not type-check until its text is pinned here.
  const examples: { readonly [Tag in Template.Problem["_tag"]]: readonly [Template.Problem, string] } = {
    EditorFormat: [
      Template.Problem.cases.EditorFormat.make({}),
      "This workflow is in the editor's format (File > Save). Export it in the API format (File > Export (API)), or convert it with EditorWorkflow.toApi."
    ],
    BadSettings: [
      Template.Problem.cases.BadSettings.make({ message: "Expected string" }),
      "The workflow's effect-comfy settings cannot be read: Expected string. Fix them, or remove them to use the defaults."
    ],
    MalformedNode: [
      Template.Problem.cases.MalformedNode.make({ nodeId: "11", message: "Expected object" }),
      "Node 11 is not a ComfyUI node: Expected object. Export the workflow from ComfyUI again."
    ],
    UnknownNodeClass: [
      Template.Problem.cases.UnknownNodeClass.make({ nodeId: "10", classType: "UpscaleModelLoader" }),
      "Node 10 is a UpscaleModelLoader, which this server does not have. Install the custom node that provides it, or remove node 10. If it is installed, ComfyUI's log says why it does not work."
    ],
    UnknownInput: [
      Template.Problem.cases.UnknownInput.make({ nodeId: "5", classType: "EmptyLatentImage", input: "widht" }),
      'Node 5 sets "widht", which EmptyLatentImage does not have. Remove it, or update the node to the version that has it.'
    ],
    NoOutputNode: [
      Template.Problem.cases.NoOutputNode.make({}),
      "The workflow has no output node, one that saves or shows a result (such as SaveImage or PreviewImage), so ComfyUI would run nothing and refuses it. Add one, linked to the result to keep."
    ],
    MalformedLink: [
      Template.Problem.cases.MalformedLink.make({ nodeId: "3", input: "model" }),
      'Node 3\'s model holds a list that is not a link, and ComfyUI reads every list as one. A link is the id of a node and the number of one of its outputs, such as ["4", 0].'
    ],
    MissingSource: [
      Template.Problem.cases.MissingSource.make({ nodeId: "3", input: "model", source: "40" }),
      "Node 3's model is linked to node 40, which this workflow does not have. Link it to a node that is there."
    ],
    MissingOutput: [
      Template.Problem.cases.MissingOutput.make({
        nodeId: "6",
        input: "clip",
        source: "4",
        sourceClass: "CheckpointLoaderSimple",
        slot: 3,
        outputs: 3
      }),
      "Node 6's clip is linked to output 3 of node 4 (CheckpointLoaderSimple), which has outputs 0 to 2. Link it to an output that is there."
    ],
    MissingInput: [
      Template.Problem.cases.MissingInput.make({ nodeId: "9", classType: "SaveImage", input: "images" }),
      "Node 9 (SaveImage) requires images, which the workflow neither links nor gives a value. Link it to another node's output, or, when the editor fills it (a 3D viewer's state, say), export the workflow from the editor with File > Export (API)."
    ],
    Loop: [
      Template.Problem.cases.Loop.make({ nodes: ["2", "3"] }),
      "Nodes 2, 3 feed each other in a loop, which ComfyUI cannot run. Remove one of the links."
    ],
    UnknownName: [
      Template.Problem.cases.UnknownName.make({ name: "Positive.txt", closest: ["Positive.text"] }),
      '"Positive.txt" names no input of this workflow. Did you mean "Positive.text"?'
    ],
    AmbiguousName: [
      Template.Problem.cases.AmbiguousName.make({ name: "Negative.text", candidates: ["6.text", "7.text"] }),
      '"Negative.text" could mean 6.text or 7.text. Use one of those addresses instead.'
    ],
    NotSettable: [
      Template.Problem.cases.NotSettable.make({
        name: "KSampler.model",
        address: "3.model",
        reason: "it is connected to node 4"
      }),
      '"KSampler.model" (3.model) cannot be set: it is connected to node 4. Set an input that takes a value instead.'
    ],
    BadValue: [
      Template.Problem.cases.BadValue.make({
        name: "steps",
        address: "3.steps",
        message: "Expected a value greater than or equal to 1"
      }),
      '"steps" (3.steps): Expected a value greater than or equal to 1. Give it a value the input takes.'
    ],
    UnknownChoice: [
      Template.Problem.cases.UnknownChoice.make({
        name: "Model.ckpt_name",
        address: "4.ckpt_name",
        value: "sd_xl_base.safetensors",
        choices: Template.Choices.cases.Closest.make({
          choices: ["sd_xl_base_1.0.safetensors", "SDXL/sd_xl_base.safetensors"]
        })
      }),
      '"Model.ckpt_name" (4.ckpt_name) is "sd_xl_base.safetensors", which is not one of the server\'s choices for it. Did you mean "sd_xl_base_1.0.safetensors" or "SDXL/sd_xl_base.safetensors"?'
    ],
    Conflict: [
      Template.Problem.cases.Conflict.make({ address: "5.width", names: ["width", "wide"] }),
      "5.width is set more than once, by width and wide. Keep one of them."
    ],
    MissingValue: [
      Template.Problem.cases.MissingValue.make({ address: "2.upscale_method" }),
      "2.upscale_method is required and has no value. Give it one by its address or a name."
    ],
    NotUploadable: [
      Template.Problem.cases.NotUploadable.make({ name: "Upscale.scale_by", address: "2.scale_by" }),
      '"Upscale.scale_by" (2.scale_by) does not take an uploaded file. Upload to an image input, or give this one a value.'
    ],
    UnknownOutput: [
      Template.Problem.cases.UnknownOutput.make({ name: "Preview", closest: [] }),
      '"Preview" names no output node of this workflow. Use the title or id of one of its output nodes.'
    ]
  }

  it("says what is wrong and how to fix it, for every kind of problem", () => {
    for (const [problem, text] of Record.values(examples)) {
      assert.strictEqual(Template.describeProblem(problem), text)
    }
  })

  it("lists the choices when none is near and there are few, and counts them when there are many", () => {
    const prefix = `"sampler" (3.sampler_name) is "ddim", which is not one of the server's choices for it. `
    assert.strictEqual(
      unknownChoice("ddim", Template.Choices.cases.All.make({ choices: ["euler", "euler_ancestral", "dpmpp_2m"] })),
      `${prefix}Use one of its choices: "euler", "euler_ancestral" or "dpmpp_2m".`
    )
    assert.strictEqual(
      unknownChoice("ddim", Template.Choices.cases.All.make({ choices: ["euler"] })),
      `${prefix}Its only choice is "euler".`
    )
    assert.strictEqual(
      unknownChoice("ddim", Template.Choices.cases.All.make({ choices: [] })),
      `${prefix}The server has no choices for it. Add one to the server (such as a model file), then try again.`
    )
    assert.strictEqual(
      unknownChoice("ddim", Template.Choices.cases.Many.make({ count: 240 })),
      `${prefix}The server has 240 choices for it. List the parameters to see them.`
    )
  })

  it("escapes the value it repeats, and cuts a long one", () => {
    const choices = Template.Choices.cases.All.make({ choices: [] })
    assert.include(unknownChoice('say "hi"\n\\\u0001', choices), `is "say \\"hi\\"\\n\\\\\\u0001", which`)
    const long = String.repeat("a", 500)
    assert.include(unknownChoice(long, choices), `is "${String.repeat("a", 200)}..." (500 characters), which`)
    assert.include(unknownChoice(7, choices), "is 7, which")
  })

  it("makes a name problem without nearest names, as code from before them did", () => {
    assert.deepStrictEqual(Template.Problem.cases.UnknownName.make({ name: "x" }).closest, [])
  })

  it.effect("reads a name problem from a server that sends no nearest names", () =>
    Effect.map(Schema.decodeEffect(Template.Problem)({ _tag: "UnknownOutput", name: "x" }), (problem) =>
      assert.deepStrictEqual(problem, Template.Problem.cases.UnknownOutput.make({ name: "x", closest: [] }))
    )
  )
})

// The workflow with sampler "ddim", and the server's choices replaced by `samplers`.
const withSamplers = (samplers: ReadonlyArray<string>) =>
  Effect.flatMap(specs, (all) =>
    Template.make(
      {
        ...txt2img,
        "3": {
          class_type: "KSampler",
          inputs: {
            seed: 1,
            steps: 20,
            cfg: 8,
            sampler_name: "ddim",
            scheduler: "normal",
            denoise: 1,
            model: ["4", 0],
            positive: ["6", 0],
            negative: ["7", 0],
            latent_image: ["5", 0]
          }
        }
      },
      Record.map(all, (spec) =>
        spec.classType === "KSampler"
          ? {
              ...spec,
              inputs: Array.map(spec.inputs, (slot) =>
                slot.name === "sampler_name" && NodeSpec.InputSpec.guards.Combo(slot.spec)
                  ? { ...slot, spec: { ...slot.spec, options: samplers } }
                  : slot
              )
            }
          : spec
      )
    )
  )

// The choices offered for the sampler "ddim" when the server's are `samplers`.
const choicesOf = (samplers: ReadonlyArray<string>) =>
  Effect.map(problemsOf(withSamplers(samplers)), (problems) =>
    Array.map(problems, (problem) => (Template.Problem.guards.UnknownChoice(problem) ? problem.choices : problem))
  )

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
          _tag: "UnknownChoice",
          name: "3.sampler_name",
          address: "3.sampler_name",
          value: "ddim",
          choices: { _tag: "All", choices: ["euler", "euler_ancestral", "dpmpp_2m"] }
        },
        { _tag: "UnknownName", name: "denoise", closest: ["KSampler.denoise"] },
        { _tag: "Conflict", address: "3.cfg", names: ["KSampler.cfg", "3.cfg"] }
      ])
    })
  )

  it.effect("suggests the names and choices nearest to ones that match nothing", () =>
    Effect.gen(function* () {
      const template = yield* make(txt2img)
      const problems = yield* problemsOf(
        Template.apply(template, {
          "positive.text": "a fox",
          steps: 30,
          "KSampler.sampler_name": "Euler",
          "4.ckpt_name": "sd_xl_base.safetensors"
        })
      )
      assert.deepStrictEqual(problems, [
        { _tag: "UnknownName", name: "positive.text", closest: ["Positive.text"] },
        { _tag: "UnknownName", name: "steps", closest: ["KSampler.steps"] },
        {
          _tag: "UnknownChoice",
          name: "KSampler.sampler_name",
          address: "3.sampler_name",
          value: "Euler",
          choices: { _tag: "Closest", choices: ["euler"] }
        },
        {
          _tag: "UnknownChoice",
          name: "4.ckpt_name",
          address: "4.ckpt_name",
          value: "sd_xl_base.safetensors",
          choices: { _tag: "Closest", choices: ["sd_xl_base_1.0.safetensors"] }
        }
      ])
    })
  )

  it.effect("offers all of a short choice list, none of an empty one, and counts a long one", () =>
    Effect.gen(function* () {
      const many = Array.makeBy(11, (i) => `sampler_${i}`)
      assert.deepStrictEqual(yield* choicesOf([]), [{ _tag: "All", choices: [] }])
      assert.deepStrictEqual(yield* choicesOf(Array.take(many, 10)), [{ _tag: "All", choices: Array.take(many, 10) }])
      assert.deepStrictEqual(yield* choicesOf(many), [{ _tag: "Many", count: 11 }])
    })
  )

  it.effect("suggests one name for each input, the nearest of its names", () =>
    Effect.gen(function* () {
      const template = yield* make(txt2img, { params: { prompt: { input: "Positive.text" } } })
      const problems = yield* problemsOf(Template.apply(template, { promt: "a fox", "3.step": 30, seed: 1 }))
      assert.deepStrictEqual(problems, [
        { _tag: "UnknownName", name: "promt", closest: ["prompt"] },
        { _tag: "UnknownName", name: "3.step", closest: ["3.steps"] },
        { _tag: "UnknownName", name: "seed", closest: ["KSampler.seed"] }
      ])
    })
  )

  it.effect("suggests output nodes by title or id, and no unrelated short id", () =>
    Effect.gen(function* () {
      const template = yield* make(txt2img)
      const problems = yield* problemsOf(Template.outputNodes(template, ["Save Imag", "8", "90"]))
      assert.deepStrictEqual(problems, [
        { _tag: "UnknownOutput", name: "Save Imag", closest: ["Save Image"] },
        { _tag: "UnknownOutput", name: "8", closest: [] },
        { _tag: "UnknownOutput", name: "90", closest: ["9"] }
      ])
    })
  )

  // Names were looked up on a plain object, so "toString" found
  // Object.prototype.toString and the check died instead of reporting it.
  it.effect("treats names that are Object.prototype keys as unknown, and such a title as any other", () =>
    Effect.gen(function* () {
      const declared = yield* problemsOf(make(txt2img, { params: { prompt: { input: "toString" } } }))
      assert.deepStrictEqual(declared, [{ _tag: "UnknownName", name: "toString", closest: [] }])
      const template = yield* make(
        {
          ...txt2img,
          "6": {
            class_type: "CLIPTextEncode",
            inputs: { text: "a cat", clip: ["4", 1] },
            _meta: { title: "constructor" }
          }
        },
        { params: { constructor: { input: "6.text" } } }
      )
      assert.deepStrictEqual(parameterAt(template, "6.text").names, ["constructor.text", "constructor"])
      const given = yield* problemsOf(Template.apply(template, { toString: 1, constructor: "a dog" }))
      assert.deepStrictEqual(given, [{ _tag: "UnknownName", name: "toString", closest: [] }])
    })
  )

  // An input was read from a plain object, so an optional `constructor` the
  // workflow left out held Object.prototype's function, which failed the
  // input's check.
  it.effect("leaves out an optional input named like an Object.prototype key", () =>
    Effect.gen(function* () {
      const all = yield* withClasses({
        Probe: {
          name: "Probe",
          input: {
            required: { text: ["STRING", {}] },
            optional: { constructor: ["STRING", {}], toString: ["INT", {}] }
          },
          output: [],
          output_node: true
        }
      })
      const template = yield* Template.make({ "1": { class_type: "Probe", inputs: { text: "a" } } }, all)
      assert.isUndefined(parameterAt(template, "1.constructor").value)
      assert.isUndefined(parameterAt(template, "1.toString").value)
      assert.deepStrictEqual(inputs(yield* Template.apply(template, { "1.constructor": "b" }), "1"), {
        text: "a",
        constructor: "b"
      })
    })
  )

  // Node 1 titled "2" made "2.value" mean node 1's value as well as node 2's:
  // `apply` found it ambiguous, so node 2's value could not be set, and
  // `valuesFromText` read the text as node 1's integer.
  it.effect("lets an address mean its own input, whatever another node's title makes of it", () =>
    Effect.gen(function* () {
      const all = yield* withClasses({
        PrimitiveInt: primitiveInt,
        PrimitiveString: {
          name: "PrimitiveString",
          input: { required: { value: ["STRING", {}] } },
          output: ["STRING"]
        },
        PreviewAny: {
          name: "PreviewAny",
          input: { required: { source: ["*", {}] } },
          output: ["STRING"],
          output_node: true
        }
      })
      const template = yield* Template.make(
        {
          "1": { class_type: "PrimitiveInt", inputs: { value: 7 }, _meta: { title: "2" } },
          "2": { class_type: "PrimitiveString", inputs: { value: "a cat" } },
          "3": { class_type: "PreviewAny", inputs: { source: ["2", 0] } }
        },
        all
      )
      assert.deepStrictEqual(parameterAt(template, "1.value").names, [])
      const values = Template.valuesFromText(template.parameters, { "2.value": "007" })
      assert.deepStrictEqual(values, { "2.value": "007" })
      const workflow = yield* Template.apply(template, values)
      assert.deepStrictEqual(inputs(workflow, "1"), { value: 7 })
      assert.deepStrictEqual(inputs(workflow, "2"), { value: "007" })

      // Declaring settings under a node's own address works even when another
      // node has that id as its title; giving that address to the other node is still ambiguous.
      const withOwnDeclared = yield* Template.make(
        {
          "1": { class_type: "PrimitiveString", inputs: { value: "first" }, _meta: { title: "2" } },
          "2": { class_type: "PrimitiveString", inputs: { value: "second" } },
          "3": { class_type: "PreviewAny", inputs: { source: ["2", 0] } }
        },
        all,
        { params: { "2.value": { input: "2.value", description: "second" } } }
      )
      assert.strictEqual(parameterAt(withOwnDeclared, "2.value").description, "second")
      assert.deepStrictEqual(inputs(yield* Template.apply(withOwnDeclared, { "2.value": "updated" }), "2"), {
        value: "updated"
      })
      assert.deepStrictEqual(
        yield* problemsOf(
          Template.make(
            {
              "1": { class_type: "PrimitiveString", inputs: { value: "first" }, _meta: { title: "2" } },
              "2": { class_type: "PrimitiveString", inputs: { value: "second" } },
              "3": { class_type: "PreviewAny", inputs: { source: ["2", 0] } }
            },
            all,
            { params: { "2.value": { input: "1.value" } } }
          )
        ),
        [{ _tag: "AmbiguousName", name: "2.value", candidates: ["1.value", "2.value"] }]
      )
    })
  )

  it.effect("sets an optional input the workflow left out, and requires required ones", () =>
    Effect.gen(function* () {
      const template = yield* make({
        "1": { class_type: "LoadImage", inputs: { image: "cat.png" } },
        "2": { class_type: "ImageScaleBy", inputs: { image: ["1", 0], scale_by: 2 } },
        "3": { class_type: "SaveImage", inputs: { images: ["2", 0], filename_prefix: "big" } }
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

  // A required seed the workflow left out was reported missing although a
  // value was drawn for it, and seeds were drawn before the values were checked.
  it.effect("draws a seed the workflow leaves out, and nothing when a value is wrong", () =>
    Effect.gen(function* () {
      const template = yield* make({
        ...txt2img,
        "3": {
          class_type: "KSampler",
          inputs: {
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
        }
      })
      assert.deepStrictEqual(yield* problemsOf(Template.apply(template, {})), [
        { _tag: "MissingValue", address: "3.seed" }
      ])
      const drawn = yield* Template.apply(template, {}, { randomizeSeeds: true }).pipe(Random.withSeed("test"))
      assert.isTrue(Number.isSafeInteger(inputs(drawn, "3")["seed"]))
      const refused = yield* problemsOf(
        Template.apply(template, { "3.steps": 0 }, { randomizeSeeds: true }).pipe(
          Effect.provideService(Random.Random, unused)
        )
      )
      assert.deepStrictEqual(
        Array.map(refused, (problem) => Template.Problem.guards.BadValue(problem) && problem.address),
        ["3.steps"]
      )
    })
  )

  // PrimitiveInt's value has a control widget too, which starts at `fixed`:
  // 76 gallery templates of ComfyUI 0.46.4 hold a width, a height, a step
  // count or a frame rate in one, which randomizeSeeds overwrote.
  it.effect("draws new values only for seeds whose control widget starts at randomize", () =>
    Effect.gen(function* () {
      const all = yield* withClasses({ PrimitiveInt: primitiveInt })
      const template = yield* Template.make(
        {
          ...txt2img,
          "5": { class_type: "EmptyLatentImage", inputs: { width: ["10", 0], height: 512, batch_size: 1 } },
          "10": { class_type: "PrimitiveInt", inputs: { value: 1024 }, _meta: { title: "Width" } }
        },
        all
      )
      const drawn = yield* Template.apply(template, {}, { randomizeSeeds: true }).pipe(Random.withSeed("test"))
      assert.strictEqual(inputs(drawn, "10")["value"], 1024)
      assert.notStrictEqual(inputs(drawn, "3")["seed"], inputs(template.workflow, "3")["seed"])
    })
  )

  it.effect(
    "leaves an omitted optional seed omitted, while drawing a present optional seed and an omitted required seed",
    () =>
      Effect.gen(function* () {
        const all = yield* withClasses({
          Seeded: {
            name: "Seeded",
            input: {
              required: {
                seed: ["INT", { min: 0, max: 2 ** 32, control_after_generate: true }]
              },
              optional: {
                noise_seed: ["INT", { min: 0, max: 2 ** 32, control_after_generate: true }]
              }
            },
            output: [],
            output_node: true
          }
        })
        const omittedOptional = yield* Template.make({ "1": { class_type: "Seeded", inputs: { seed: 7 } } }, all)
        const kept = yield* Template.apply(omittedOptional, { "1.seed": 7 }, { randomizeSeeds: true }).pipe(
          Effect.provideService(Random.Random, unused)
        )
        assert.isFalse(Record.has(inputs(kept, "1"), "noise_seed"))

        // Omitted required seed is drawn, while omitted optional seed stays omitted.
        const omittedBoth = yield* Template.make({ "1": { class_type: "Seeded", inputs: {} } }, all)
        const drawnRequired = yield* Template.apply(omittedBoth, {}, { randomizeSeeds: true }).pipe(
          Random.withSeed("test")
        )
        assert.isTrue(Number.isSafeInteger(inputs(drawnRequired, "1")["seed"]))
        assert.isFalse(Record.has(inputs(drawnRequired, "1"), "noise_seed"))

        // A present optional seed is drawn like any other seed.
        const presentOptional = yield* Template.make(
          { "1": { class_type: "Seeded", inputs: { seed: 7, noise_seed: 11 } } },
          all
        )
        const drawnBoth = yield* Template.apply(presentOptional, { "1.seed": 7 }, { randomizeSeeds: true }).pipe(
          Random.withSeed("test")
        )
        assert.strictEqual(inputs(drawnBoth, "1")["seed"], 7)
        const noiseSeed = inputs(drawnBoth, "1")["noise_seed"]
        assert.isTrue(Number.isSafeInteger(noiseSeed) && noiseSeed !== 11)
      })
  )

  it.effect("reads typed text by the type of the input each name means", () =>
    Effect.gen(function* () {
      const template = yield* make(txt2img)
      assert.deepStrictEqual(
        Template.valuesFromText(template.parameters, {
          "3.steps": "25",
          "Positive.text": "007",
          "Nowhere.steps": "3"
        }),
        { "3.steps": 25, "Positive.text": "007", "Nowhere.steps": "3" }
      )
    })
  )

  it.effect("says why text given for a number reads as none", () =>
    Effect.gen(function* () {
      const template = yield* make(txt2img)
      const fromText = Template.valuesFromText(template.parameters, { "3.steps": "0x10", "3.cfg": " 8 " })
      assert.deepStrictEqual(yield* problemsOf(Template.apply(template, fromText)), [
        { _tag: "BadValue", name: "3.steps", address: "3.steps", message: 'Expected a decimal number, got "0x10"' },
        { _tag: "BadValue", name: "3.cfg", address: "3.cfg", message: 'Expected a decimal number, got " 8 "' }
      ])
      // Decimal text given where a number is due, not read from text, is only no number.
      assert.deepStrictEqual(yield* problemsOf(Template.apply(template, { "3.steps": "12" })), [
        { _tag: "BadValue", name: "3.steps", address: "3.steps", message: "Expected number" }
      ])
    })
  )
})

// Another output node for `upscale`, which saves from nodes 3 ("Big") and
// 4 ("Small"); its nodes 1 ("Photo") and 2 ("Upscale") are not output nodes.
const saveImage = (title: string) => ({
  class_type: "SaveImage",
  inputs: { images: ["2", 0], filename_prefix: "copy" },
  _meta: { title }
})

describe("Template.outputNodes", () => {
  it.effect("finds output nodes by id or title, in the order named, each once", () =>
    Effect.gen(function* () {
      const template = yield* make(upscale)
      assert.deepStrictEqual(yield* Template.outputNodes(template, ["Small", "3", "Big", "4"]), ["4", "3"])
      assert.deepStrictEqual(yield* Template.outputNodes(template, []), [])
    })
  )

  it.effect("reads a name as an id first, even when another output node has it as its title", () =>
    Effect.gen(function* () {
      const template = yield* make({ ...upscale, "5": saveImage("3") })
      assert.deepStrictEqual(yield* Template.outputNodes(template, ["3", "5"]), ["3", "5"])
      // Suggesting node 5 must use its id, not its title "3" which resolves to node 3.
      assert.deepStrictEqual(yield* problemsOf(Template.outputNodes(template, ["30"])), [
        { _tag: "UnknownOutput", name: "30", closest: ["3", "5"] }
      ])
    })
  )

  it.effect("reports every name that matches no output node, or several, at once", () =>
    Effect.gen(function* () {
      const template = yield* make({ ...upscale, "5": saveImage("Big") })
      const problems = yield* problemsOf(Template.outputNodes(template, ["Big", "4", "Photo", "2"]))
      assert.deepStrictEqual(problems, [
        { _tag: "AmbiguousName", name: "Big", candidates: ["3", "5"] },
        { _tag: "UnknownOutput", name: "Photo", closest: [] },
        { _tag: "UnknownOutput", name: "2", closest: [] }
      ])
    })
  )
})
