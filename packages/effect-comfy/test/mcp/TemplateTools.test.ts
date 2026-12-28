/**
 * Workflows as MCP tools, by what an agent gets: the tools and their inputs,
 * what a call has ComfyUI run, and what it answers. Which values a template
 * takes is for the tests of `Template` and `RunTemplate`.
 */
import { assert, describe, it, layer } from "@effect/vitest"
import { Array, Bytes, Effect, Layer, Option, Record, Ref, Result, Schema } from "effect"
import { McpSchema } from "effect/ai"
import { Base64 } from "effect/encoding"
import { ComfyClient, ComfySchema } from "../../src/index.ts"
import { RpcMcp, TemplateTools } from "../../src/mcp/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { ApiWorkflow, type Template, type Workflow } from "../../src/workflow/index.ts"
import { parseJson } from "../ComfyRpcEnv.ts"
import { FakeComfyNode, fakeComfyNodeWith } from "../FakeComfyNode.ts"
import { bearer, openHost } from "../hosts.ts"
import { load, node, save } from "../templates.ts"
import { connect, errorOf, picturesOf, textOf } from "./session.ts"

const { Gallery, Inline, Saved } = ComfySchema.TemplateSource.cases
const gallery = (name: string) => ComfySchema.GalleryName.make(name)
const saved = Saved.make({ path: ComfySchema.WorkflowPath.make("txt2img.json") })

type Arguments = Readonly<Record<string, unknown>>

const over = (fake: typeof FakeComfyNode) => ComfyClient.layerFromConnection.pipe(Layer.provideMerge(fake))

/** A session with a server whose one tool, `run`, runs `workflow`. */
const serving = (workflow: Workflow.Workflow, tool: Partial<TemplateTools.TemplateTool> = {}) =>
  connect(TemplateTools.layer([{ name: "run", source: Inline.make({ workflow }), ...tool }]))

/** The one tool a server has. */
const toolOf = Effect.fnUntraced(function* (session: Effect.Success<ReturnType<typeof serving>>) {
  const { tools } = yield* session.listTools()
  return yield* Schema.decodeUnknownEffect(
    Schema.Tuple([
      Schema.Struct({
        name: Schema.String,
        description: Schema.String,
        inputSchema: Schema.Struct({
          properties: Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Unknown)),
          required: Schema.optionalKey(Schema.Array(Schema.String)),
          additionalProperties: Schema.Boolean
        })
      })
    ])
  )(tools).pipe(
    Effect.map(([tool]) => tool),
    Effect.orDie
  )
})

const Posted = Schema.Struct({
  prompt: Schema.Record(Schema.String, ApiWorkflow.ApiNode),
  extra_data: Schema.optionalKey(Schema.Struct({ extra_pnginfo: Schema.Record(Schema.String, Schema.Unknown) }))
})

/** The prompts ComfyUI was sent. */
const posted = Effect.gen(function* () {
  const bodies = yield* (yield* FakeComfy.Fake).posted("/prompt")
  return yield* Effect.orDie(Schema.decodeUnknownEffect(Schema.Array(Posted))(bodies))
})

/** The inputs of a node in each prompt ComfyUI was sent. */
const queued = (id: string) =>
  Effect.map(posted, (prompts) => Array.map(prompts, ({ prompt }) => prompt[id]?.inputs ?? {}))

/** A node class with an input of each kind that a tool describes in a way of its own. */
const Picker = {
  name: "Picker",
  display_name: "Picker",
  input: {
    required: {
      subject: ["STRING", {}],
      count: [[1, 2, 4], { default: 1 }],
      steps: ["INT", { default: 20, min: 1, max: 100 }],
      size: [["auto", 512], { default: "auto" }]
    },
    optional: {
      model: ["COMBO", { options: [] }],
      tags: ["COMBO", { options: ["red", "blue"], multiselect: true }]
    }
  },
  output: ["IMAGE"],
  output_node: true
}

/** A node class that takes a list in a link's place, and one it can do without. */
const Boxes = {
  name: "Boxes",
  display_name: "Boxes",
  input: { required: { boxes: ["ARRAY", {}] }, optional: { marks: ["ARRAY", {}] } },
  output: [],
  output_node: true
}

/** The class whose node fails in the fake. */
const Fails = { name: "Fails", display_name: "Fails", input: {}, output: [], output_node: true }

const pick = (inputs: Arguments) => ({ "1": node("Picker", { count: 1, steps: 20, size: "auto", ...inputs }) })

describe("the names of the tools", () => {
  layer(over(FakeComfyNode))((test) => {
    test.effect.each<
      readonly [
        what: string,
        names: ReadonlyArray<string>,
        reserved: ReadonlyArray<string>,
        problems: ReadonlyArray<string>
      ]
    >([
      ["a reserved name that is empty", ["fox"], ["GetQueue", ""], ["a reserved tool name is empty"]],
      [
        "a template with another tool's name",
        ["Get.Queue"],
        ["Get_Queue"],
        ['"Get_Queue" and "Get.Queue" would both be the tool Get_Queue']
      ],
      ["two templates of one name", ["a b", "a.b"], [], ['"a b" and "a.b" would both be the tool a_b']]
    ])("refuse %s", ([_what, names, reserved, problems]) =>
      Effect.gen(function* () {
        const templates = Array.map(names, (name) => ({ name, source: saved }))
        const error = yield* Effect.flip(connect(TemplateTools.layer(templates, { reserved })))
        assert.deepStrictEqual(error, new RpcMcp.DefinitionError({ problems }))
      })
    )

    test.effect("say which template has none, by its source", () =>
      Effect.gen(function* () {
        const sources = [
          saved,
          Gallery.make({ name: gallery("flux") }),
          Gallery.make({ module: gallery("my-nodes"), name: gallery("flux") }),
          Inline.make({ workflow: {} })
        ]
        const templates = Array.map(sources, (source) => ({ name: "", source }))
        const error = yield* Effect.flip(connect(TemplateTools.layer(templates)))
        assert.deepStrictEqual(
          error,
          new RpcMcp.DefinitionError({
            problems: [
              "the template saved:txt2img.json has an empty name, and its tool is named after it",
              "the template gallery:flux has an empty name, and its tool is named after it",
              "the template gallery:my-nodes/flux has an empty name, and its tool is named after it",
              "the template given inline has an empty name, and its tool is named after it"
            ]
          })
        )
      })
    )

    test.effect("are the templates', beside a description from the settings or one that says what the tool does", () =>
      Effect.gen(function* () {
        const plain = Inline.make({ workflow: Samples.txt2img })
        const { tools } = yield* (yield* connect(
          TemplateTools.layer([
            { name: "a fox", source: saved },
            { name: "plain", source: plain }
          ])
        )).listTools()
        assert.deepStrictEqual(
          Array.map(tools, ({ annotations, description, name }) => [
            name,
            description,
            annotations?.readOnlyHint,
            annotations?.destructiveHint
          ]),
          [
            ["a_fox", FakeComfy.savedSettings.description, false, false],
            [
              "plain",
              'Runs the ComfyUI workflow "plain" and returns its last event, with the output images when it succeeds.',
              false,
              false
            ]
          ]
        )
      })
    )
  })
})

const nullable = (...anyOf: ReadonlyArray<unknown>) => ({ anyOf: [...anyOf, { type: "null" }] })

const color = [{ type: "string", enum: ["red", "blue"] }, { type: "string" }]

const file = {
  type: "object",
  properties: {
    filename: { type: "string" },
    bytes: { type: "string", format: "byte", contentEncoding: "base64" }
  },
  required: ["filename", "bytes"],
  additionalProperties: false,
  description: "A file to upload for this input (filename and base64-encoded bytes)."
}

const Picking = over(fakeComfyNodeWith({ objectInfo: { ...Samples.objectInfo, Boxes, Picker, Fails } }))

describe("the inputs of a tool", () => {
  layer(Picking)((test) => {
    // One that can be left out takes null too, which some MCP clients send for it. A list is
    // never the last word: the files a server has change while the tool is served.
    test.effect.each<readonly [what: string, input: string, schema: Arguments, required?: "required"]>([
      ["a text without a value", "1.subject", { type: "string" }, "required"],
      ["a number in a range", "1.steps", nullable({ type: "integer", minimum: 1, maximum: 100 })],
      [
        "a choice of texts and numbers",
        "1.size",
        nullable(
          { type: "string", enum: ["auto"] },
          { type: "number", enum: [512] },
          { type: "string" },
          { type: "number" }
        )
      ],
      ["a choice of numbers", "1.count", nullable({ type: "number", enum: [1, 2, 4] }, { type: "number" })],
      ["a list ComfyUI has nothing in", "1.model", nullable({ type: "string" })],
      ["several of a list", "1.tags", nullable(...color, { type: "array", items: { anyOf: color } })],
      ["a file", "2.image", nullable({ type: "string", enum: ["cat.png", "dog.png"] }, { type: "string" }, file)]
    ])("say what ComfyUI takes for %s", ([_what, input, schema, required]) =>
      Effect.gen(function* () {
        const workflow = { ...pick({}), "2": load("cat.png") }
        const { inputSchema } = yield* toolOf(yield* serving(workflow, { settings: { params: { value: { input } } } }))
        assert.deepStrictEqual(inputSchema, {
          properties: { value: schema },
          ...(required === undefined ? {} : { required: ["value"] }),
          additionalProperties: false
        })
      })
    )

    test.effect.each<readonly [what: string, beside: Arguments, required?: "required"]>([
      ["with the one its only output needs", {}, "required"],
      ["with none required beside an output that needs none", pick({ subject: "a fox" })]
    ])("say that a list goes in a link's place, %s", ([_what, beside, required]) =>
      Effect.gen(function* () {
        const settings = { params: { boxes: { input: "4.boxes" }, marks: { input: "4.marks" } } }
        const { inputSchema } = yield* toolOf(yield* serving({ ...beside, "4": node("Boxes") }, { settings }))
        const list = { type: "array", items: { description: "Any JSON value" } }
        assert.deepStrictEqual(inputSchema, {
          properties: { boxes: required === undefined ? nullable(list) : list, marks: nullable(list) },
          ...(required === undefined ? {} : { required: ["boxes"] }),
          additionalProperties: false
        })
      })
    )

    test.effect("are the declared ones with their descriptions, or all that can be set", () =>
      Effect.gen(function* () {
        const described = Effect.fnUntraced(function* (settings: Template.Settings) {
          const { inputSchema } = yield* toolOf(yield* serving(Samples.txt2img, { settings }))
          return Record.map(inputSchema.properties, ({ description }) => description)
        })
        const params = {
          prompt: { input: "Positive.text", description: "What to draw" },
          "how many": { input: "5.batch_size", description: "Pictures at once" },
          steps: { input: "3.steps" }
        }
        assert.deepStrictEqual(yield* described({ params }), {
          prompt: "What to draw",
          how_many: "Pictures at once",
          steps: undefined
        })
        // Claude's API refuses a tool with a space in an input's name.
        assert.deepStrictEqual(yield* described({}), {
          "KSampler.seed": undefined,
          "KSampler.steps": undefined,
          "KSampler.cfg": undefined,
          "KSampler.sampler_name": undefined,
          "KSampler.scheduler": undefined,
          "KSampler.denoise": undefined,
          "Load_Checkpoint.ckpt_name": "Load Checkpoint.ckpt_name",
          "Empty_Latent_Image.width": "Empty Latent Image.width",
          "Empty_Latent_Image.height": "Empty Latent Image.height",
          "Empty_Latent_Image.batch_size": "Empty Latent Image.batch_size",
          "Positive.text": undefined,
          "Negative.text": undefined,
          "Save_Image.filename_prefix": "Save Image.filename_prefix"
        })
      })
    )
  })
})

describe("what a call has ComfyUI run", () => {
  const photo = { filename: "fox.png", bytes: Base64.encode(FakeComfy.imageBytes) }
  const tagged = { params: { tags: { input: "1.tags" }, count: { input: "1.count" }, subject: { input: "1.subject" } } }

  layer(Picking, { buildPerTest: true })((test) => {
    test.effect.each<
      readonly [
        what: string,
        workflow: Workflow.Workflow,
        settings: Template.Settings,
        given: Arguments,
        id: string,
        inputs: Arguments
      ]
    >([
      ["the workflow with the values given", Samples.txt2img, {}, { "Positive.text": "a fox" }, "6", { text: "a fox" }],
      [
        "a value under the name made for Claude",
        Samples.txt2img,
        {},
        { "Load_Checkpoint.ckpt_name": "sd_xl_base_1.0.safetensors" },
        "4",
        { ckpt_name: "sd_xl_base_1.0.safetensors" }
      ],
      [
        "values under declared names that needed one",
        Samples.txt2img,
        { params: { "how many": { input: "5.batch_size" }, "how-wide?": { input: "5.width" } } },
        { how_many: 4, "how-wide_": 768 },
        "5",
        { batch_size: 4, width: 768, height: 512 }
      ],
      [
        "the workflow's own value for null",
        Samples.txt2img,
        {},
        { "KSampler.steps": null, "KSampler.cfg": 7 },
        "3",
        { steps: 20, cfg: 7 }
      ],
      [
        "several choices as ComfyUI reads a list",
        pick({}),
        tagged,
        { subject: "a fox", tags: ["red", "blue"], count: 4 },
        "1",
        { tags: { __value__: ["red", "blue"] }, count: 4 }
      ],
      [
        "a list in a link's place, marked as none",
        { "1": node("Boxes") },
        { params: { boxes: { input: "1.boxes" } } },
        { boxes: ["a fox", "a river"] },
        "1",
        { boxes: { __value__: ["a fox", "a river"] } }
      ],
      [
        "a file sent along, uploaded first",
        { "1": load("cat.png", "Load Image"), "2": save(["1", 0]) },
        {},
        { "Load_Image.image": photo },
        "1",
        { image: "fox.png" }
      ]
    ])("%s", ([_what, workflow, settings, given, id, inputs]) =>
      Effect.gen(function* () {
        const result = yield* (yield* serving(workflow, { settings })).callTool({ name: "run", arguments: given })
        assert.isNotTrue(result.isError, textOf(result))
        assert.deepInclude((yield* queued(id))[0], inputs)
      })
    )

    test.effect("another seed each time, unless one is given", () =>
      Effect.gen(function* () {
        const { callTool } = yield* serving(Samples.txt2img)
        yield* callTool({ name: "run", arguments: {} })
        yield* callTool({ name: "run", arguments: {} })
        yield* callTool({ name: "run", arguments: { "KSampler.seed": 7 } })
        const seeds = Array.map(yield* queued("3"), ({ seed }) => seed)
        assert.lengthOf(Array.dedupe([...seeds, 156680208700286]), 4)
        assert.strictEqual(seeds[2], 7)
      })
    )

    test.effect.each<readonly [what: string, extraData: Arguments | undefined, sent: ReadonlyArray<string>]>([
      ["with the saved workflow for ComfyUI to put in its files", undefined, ["workflow"]],
      ["or with the extra data of the template", { extra_pnginfo: {} }, []]
    ])("%s", ([_what, extraData, sent]) =>
      Effect.gen(function* () {
        const { callTool } = yield* serving(Samples.txt2imgEditor, { extraData })
        yield* callTool({ name: "run", arguments: {} })
        assert.deepStrictEqual(
          Array.map(yield* posted, ({ extra_data: extra }) => Record.keys(extra?.extra_pnginfo ?? {})),
          [sent]
        )
      })
    )
  })
})

describe("what a call answers", () => {
  layer(Picking, { buildPerTest: true })((test) => {
    test.effect.each<readonly [what: string, given: Arguments, said: string]>([
      ["a misspelled input", { "KSampler.stesp": 30 }, "KSampler.stesp"],
      ["the name that Claude can not give", { "Load Checkpoint.ckpt_name": "x" }, "Load Checkpoint.ckpt_name"],
      ["a value of another type", { "KSampler.steps": "many" }, "KSampler.steps"],
      ["a value out of range", { "KSampler.steps": 0 }, "KSampler.steps"]
    ])("%s by its name, without a run", ([_what, given, said]) =>
      Effect.gen(function* () {
        const result = yield* (yield* serving(Samples.txt2img)).callTool({ name: "run", arguments: given })
        assert.isTrue(result.isError)
        assert.include(textOf(result), said)
        assert.deepStrictEqual(yield* posted, [])
      })
    )

    test.effect.each<readonly [what: string, workflow: Workflow.Workflow, given: Arguments, error: Arguments]>([
      [
        "a choice the server does not have",
        Samples.txt2img,
        { "Load_Checkpoint.ckpt_name": "flux1-dev.safetensors" },
        {
          _tag: "TemplateInvalid",
          problems: [
            {
              _tag: "UnknownChoice",
              nodeId: "4",
              classType: "CheckpointLoaderSimple",
              input: "ckpt_name",
              name: "Load_Checkpoint.ckpt_name",
              value: "flux1-dev.safetensors",
              choices: {
                _tag: "All",
                choices: ["sd_xl_base_1.0.safetensors", "v1-5-pruned-emaonly.safetensors"]
              }
            }
          ]
        }
      ],
      ["a run that failed", { ...pick({ subject: "x" }), "10": node("Fails") }, {}, { _tag: "RunFailed", nodeId: "10" }]
    ])("with the whole error for %s", ([_what, workflow, given, error]) =>
      Effect.gen(function* () {
        const result = yield* (yield* serving(workflow)).callTool({ name: "run", arguments: given })
        assert.deepInclude(yield* errorOf(result), error)
      })
    )

    test.effect("with the whole error for a workflow deleted since", () =>
      Effect.gen(function* () {
        const { callTool } = yield* connect(TemplateTools.layer([{ name: "run", source: saved }]))
        yield* (yield* ComfyClient.ComfyClient)("DeleteWorkflow", { path: saved.path })
        const result = yield* callTool({ name: "run", arguments: {} })
        assert.deepInclude(yield* errorOf(result), { _tag: "WorkflowNotFound", path: "txt2img.json" })
      })
    )
  })
})

describe("the outputs that ComfyUI leaves out of a run", () => {
  // Its list still names dog.png, which has gone from its folder since.
  const gone = fakeComfyNodeWith({
    objectInfo: Samples.objectInfo,
    files: [{ file: { filename: "cat.png", subfolder: "", type: "input" }, bytes: FakeComfy.imageBytes }]
  })
  const cat = { "1": load("cat.png"), "2": save(["1", 0]) }
  const dog = { "3": load("dog.png"), "4": save(["3", 0]) }
  const Answer = Schema.Struct({
    last: Schema.toCodecJson(ComfySchema.RunEvent),
    nodeErrors: Schema.optionalKey(ComfySchema.NodeErrors)
  })

  layer(over(gone))((test) => {
    test.effect.each<readonly [what: string, workflow: Workflow.Workflow, leftOut: Arguments | undefined]>([
      [
        "are in the answer, with why, beside the last event of the others",
        { ...cat, ...dog },
        { "3": [["4"], ["image - Invalid image file: dog.png"]] }
      ],
      ["are not mentioned when there are none", cat, undefined]
    ])("%s", ([_what, workflow, leftOut]) =>
      Effect.gen(function* () {
        const { structuredContent } = yield* (yield* serving(workflow)).callTool({ name: "run", arguments: {} })
        const { last, nodeErrors } = yield* Schema.decodeUnknownEffect(Answer)(structuredContent)
        assert.isTrue(ComfySchema.RunEvent.guards.Succeeded(last))
        assert.deepStrictEqual(
          nodeErrors &&
            Record.map(nodeErrors, ({ dependentOutputs, errors }) => [
              dependentOutputs,
              Array.map(errors, ({ details }) => details)
            ]),
          leftOut
        )
      })
    )
  })
})

describe("the pictures of a run", () => {
  const png = { bytes: FakeComfy.imageBytes, name: "fox.png" }
  const huge = { bytes: Bytes.concat([FakeComfy.imageBytes, new Uint8Array(8 * 1024 * 1024)]), name: "huge.png" }
  const svg = { bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'), name: "fox.svg" }
  // ComfyUI saves a file of this name, and its `/view` refuses any name with two dots.
  const dotted = { ...png, name: "fox..png" }

  it.effect.each<
    readonly [
      what: string,
      saved: ReadonlyArray<{
        readonly bytes: Uint8Array
        readonly name: string
        readonly subfolder?: string
        readonly type?: "temp"
      }>,
      options: { readonly includeImages?: boolean },
      given: number,
      leftOut?: ReadonlyArray<string>
    ]
  >([
    ["come with its last event", [png], {}, 1],
    [
      "are four at most, and the answer names the others",
      Array.replicate(png, 6),
      {},
      4,
      ["4-fox.png [output] and 5-fox.png [output] not attached: only the first 4 are"]
    ],
    [
      "leave out a preview, which takes no saved one's place, and the answer says so",
      [{ ...png, type: "temp" }, ...Array.replicate(png, 4)],
      {},
      4,
      ["0-fox.png [temp] not attached: only saved pictures are"]
    ],
    [
      "leave out one too large for a model, and the answer says so, with its folder",
      [{ ...huge, subfolder: "large" }, png],
      {},
      1,
      ["large/0-huge.png [output] not attached: over 8 MiB, the most a model is sent"]
    ],
    [
      "leave out a kind that models do not take, and the answer says so",
      [svg, png],
      {},
      1,
      ["0-fox.svg [output] not attached: not a PNG, JPEG, GIF or WebP"]
    ],
    [
      "leave out one that ComfyUI does not serve, and the answer says so",
      [dotted, png, svg],
      {},
      1,
      [
        "0-fox..png [output] not attached: ComfyUI answered with status 400",
        "2-fox.svg [output] not attached: not a PNG, JPEG, GIF or WebP"
      ]
    ],
    ["stay out when the server says so", [png], { includeImages: false }, 0]
  ])("%s", ([_what, saves, options, given, leftOut = []]) =>
    Effect.gen(function* () {
      const files = Array.map(saves, ({ bytes, name, subfolder = "", type = "output" as const }, index) => {
        const ref: ComfySchema.ImageRef = { filename: `${index}-${name}`, subfolder, type }
        return { file: ref, bytes }
      })
      const comfy = FakeComfy.layerClientWith({
        onPrompt: () =>
          Effect.succeed(
            FakeComfy.Outcome.cases.Succeed.make({
              outputs: { "9": { images: Array.map(files, (made) => made.file) } },
              files
            })
          )
      })
      const { callTool } = yield* connect(
        TemplateTools.layer([{ name: "run", source: Inline.make({ workflow: Samples.txt2img }) }], options).pipe(
          Layer.provide(comfy)
        )
      )
      const result = yield* callTool({ name: "run", arguments: {} })
      assert.deepStrictEqual(
        Array.map(picturesOf(result), ({ data, mimeType }) => [mimeType, data]),
        Array.take(Array.replicate(["image/png", FakeComfy.imageBytes], 4), given)
      )
      const [summary, ...others] = Array.filterMap(result.content, (block) =>
        block.type === "text" ? Result.succeed(block.text) : Result.failVoid
      )
      // The same answer as text, for a client that does not read `structuredContent`.
      assert.deepStrictEqual(
        yield* parseJson(summary ?? ""),
        yield* Schema.decodeUnknownEffect(Schema.Json)(result.structuredContent)
      )
      assert.deepStrictEqual(others, leftOut)
    })
  )
})

describe("the headers of the server", () => {
  layer(over(FakeComfyNode))((test) => {
    test.effect(
      "open a host that wants a token in each call, to describe the templates, run them and fetch their pictures",
      () =>
        Effect.gen(function* () {
          const host = yield* openHost({ protocol: "http" })
          const tokenless = Layer.succeed(ComfyClient.ComfyClient, yield* host.client({}))
          const { callTool } = yield* connect(
            TemplateTools.layer([{ name: "run", source: saved }], {
              headers: Effect.succeed(bearer(FakeComfy.token))
            }).pipe(Layer.provide(tokenless))
          )
          const result = yield* callTool({ name: "run", arguments: { prompt: "a fox" } })
          assert.isNotTrue(result.isError, textOf(result))
          assert.lengthOf(picturesOf(result), 1)
        })
    )

    test.effect.each<
      readonly [
        what: string,
        templates: ReadonlyArray<TemplateTools.TemplateTool>,
        asked: ReadonlyArray<"at the start" | "in a call">
      ]
    >([
      [
        "at the start and in each call, whose request they can read",
        [{ name: "run", source: saved }],
        ["at the start", "in a call"]
      ],
      ["never without a template", [], []]
    ])("are asked for %s", ([_what, templates, asked]) =>
      Effect.gen(function* () {
        const seen = yield* Ref.make<ReadonlyArray<string>>([])
        const headers = Effect.gen(function* () {
          const request = yield* Effect.serviceOption(McpSchema.McpRequestContext)
          yield* Ref.update(seen, (all) => [...all, Option.isSome(request) ? "in a call" : "at the start"])
          return {}
        })
        const { callTool, listTools } = yield* connect(TemplateTools.layer(templates, { headers }))
        const { tools } = yield* listTools()
        yield* Effect.forEach(tools, ({ name }) => callTool({ name, arguments: {} }))
        assert.deepStrictEqual(yield* Ref.get(seen), asked)
      })
    )
  })
})
