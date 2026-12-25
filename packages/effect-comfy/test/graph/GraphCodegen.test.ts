import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, Record, Schema, String } from "effect"
import { GraphCodegen, NodeCodegen } from "../../src/graph/index.ts"
import { ApiWorkflow, NodeSpec } from "../../src/workflow/index.ts"
import { objectInfo, txt2img, upscale } from "../../src/testing/Samples.ts"
import * as DynamicNodes from "../fixtures/decompiled/dynamic/nodes.ts"
import * as Dynamic from "../fixtures/decompiled/dynamic/workflow.ts"
import * as Txt2img from "../fixtures/decompiled/txt2img.ts"
import * as Upscale from "../fixtures/decompiled/upscale.ts"
import { canonical, titleOf } from "./canonical.ts"

const decodeObjectInfo = Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)

// The fixtures are known to decode; a failure there is a broken test, not a result.
const specsOf = (info: unknown) =>
  Effect.map(Effect.orDie(decodeObjectInfo(info)), (definitions) => NodeSpec.fromObjectInfo(definitions))

const samples = specsOf(objectInfo)

const decodeWorkflow = Schema.decodeUnknownEffect(Schema.Record(Schema.String, ApiWorkflow.ApiNode))

// The sample workflows, as the API nodes they hold.
const sampleTxt2img = Effect.orDie(decodeWorkflow(txt2img))
const sampleUpscale = Effect.orDie(decodeWorkflow(upscale))

const importFrom = new URL("../../src/graph/index.ts", import.meta.url).href

const dataUrl = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`

const Built = Schema.Struct({
  workflow: Schema.Record(Schema.String, ApiWorkflow.ApiNode),
  ids: Schema.Record(Schema.String, Schema.String)
})

// Runs a generated module as Node does, with `Graph` from this package.
const load = (source: string) =>
  Effect.promise((): Promise<unknown> => import(/* @vite-ignore */ dataUrl(source))).pipe(
    Effect.flatMap((module) => Schema.decodeUnknownEffect(Built)(module)),
    Effect.orDie
  )

// Writes `workflow` as code over the node module of `specs`, and runs it.
const rebuild = Effect.fnUntraced(function* (
  workflow: Readonly<Record<string, ApiWorkflow.ApiNode>>,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>,
  options: GraphCodegen.Options = {}
) {
  const nodes = NodeCodegen.generate(specs, { importFrom }).source
  const generated = yield* GraphCodegen.generate(workflow, specs, {
    ...options,
    importFrom,
    nodesFrom: dataUrl(nodes)
  })
  const built = yield* load(generated.source)
  return { ...generated, ...built }
})

// The names a module binds its nodes to, or the list of their outputs' names,
// in the order it makes them.
const boundNames = (source: string): ReadonlyArray<string> =>
  Array.map(Array.fromIterable(String.matchAll(source, /^const (.+?) = /gmu)), ([, name]) => name ?? "")

// A node of a class that takes one output.
const taking = (...link: readonly [source: string, slot: number]) => ({ class_type: "Take", inputs: { it: link } })

describe("GraphCodegen", () => {
  it.effect("writes a node a statement, after the nodes it reads and otherwise in the workflow's order", () =>
    Effect.gen(function* () {
      const { source } = yield* GraphCodegen.generate(yield* sampleTxt2img, yield* samples)
      // The sampler, node 3, reads nodes 4 to 7.
      assert.deepStrictEqual(boundNames(source), [
        "[model, clip, vae]",
        "emptyLatentImage",
        "positive",
        "negative",
        "kSampler",
        "vaeDecode",
        "saveImage"
      ])
      assert.isTrue(
        String.startsWith(source, 'import { Graph } from "effect-comfy/graph"\nimport * as Nodes from "./nodes.ts"\n\n')
      )
      assert.isTrue(String.endsWith(source, "export const { workflow, ids } = Graph.compile({ saveImage })\n"))
    })
  )

  it.effect("links to an output by its name in the list of them, or to a node of one output", () =>
    Effect.gen(function* () {
      const { source } = yield* GraphCodegen.generate(yield* sampleTxt2img, yield* samples)
      // A sampler's prompts are nodes of one output, as are the variables named after them.
      assert.include(
        source,
        "Nodes.KSampler({ model, seed: 156680208700286, positive, negative, latent_image: emptyLatentImage })"
      )
      assert.include(source, "const vaeDecode = Nodes.VAEDecode({ samples: kSampler, vae })")
    })
  )

  it.effect("names a node rather than its outputs when those read are not its first, or it is compiled itself", () =>
    Effect.gen(function* () {
      const specs = yield* specsOf({
        Split: { input: { required: {} }, output: ["IMAGE", "MASK", "INT"], name: "Split" },
        Both: { input: { required: {} }, output: ["IMAGE", "MASK"], name: "Both", output_node: true },
        Take: { input: { required: { it: ["*", {}] } }, output: [], name: "Take", output_node: true }
      })
      const workflow: Record<string, ApiWorkflow.ApiNode> = {
        "1": { class_type: "Split", inputs: {} },
        "2": { class_type: "Split", inputs: {} },
        "3": { class_type: "Both", inputs: {} },
        "4": taking("1", 1),
        "5": taking("2", 0),
        "6": taking("2", 1),
        "7": taking("3", 0)
      }
      const { ids, source, workflow: built } = yield* rebuild(workflow, specs)
      assert.deepStrictEqual(Array.take(boundNames(source), 3), ["split", "[image, mask]", "both"])
      assert.include(source, "Nodes.Take({ it: split.MASK })")
      assert.include(source, "Nodes.Take({ it: mask })")
      assert.include(source, "Nodes.Take({ it: both.IMAGE })")
      assert.deepStrictEqual(Record.keys(ids), ["both", "take", "take2", "take3", "take4"])
      assert.strictEqual(Record.size(built), 7)
    })
  )

  it.effect("keeps a title that is not its class's, and builds the workflow it was written from", () =>
    Effect.gen(function* () {
      const { source, unchecked, workflow } = yield* rebuild(yield* sampleTxt2img, yield* samples)
      assert.include(source, 'Nodes.CLIPTextEncode({ text: "blurry", clip }, "Negative")')
      assert.notInclude(source, '"KSampler"')
      assert.deepStrictEqual(unchecked, [])
      assert.deepStrictEqual(canonical(workflow), canonical(yield* sampleTxt2img))
    })
  )

  it.effect("compiles a node that no node reads, though it is no output node, as the workflow has it", () =>
    Effect.gen(function* () {
      const { source } = yield* GraphCodegen.generate(
        { "1": { class_type: "LoadImage", inputs: { image: "cat.png" }, _meta: { title: "Load Image" } } },
        yield* samples
      )
      assert.include(source, 'const loadImage = Nodes.LoadImage({ image: "cat.png" })\n')
      assert.include(source, "Graph.compile({ loadImage })")
    })
  )

  it.effect("writes an empty workflow as one of no nodes", () =>
    Effect.gen(function* () {
      const { source, workflow } = yield* rebuild({}, yield* samples)
      // It imports nothing it does not use.
      assert.notInclude(source, "import * as Nodes")
      assert.include(source, "Graph.compile({})")
      assert.deepStrictEqual(workflow, {})
    })
  )

  it.effect("imports Graph and the node module from where it is told, and exports the workflow by name", () =>
    Effect.gen(function* () {
      const { source } = yield* GraphCodegen.generate(yield* sampleTxt2img, yield* samples, {
        importFrom: "../graph.ts",
        nodesFrom: "./comfy/nodes.ts",
        name: "txt2img"
      })
      assert.include(source, 'import { Graph } from "../graph.ts"')
      assert.include(source, 'import * as Nodes from "./comfy/nodes.ts"')
      assert.include(source, "export const { workflow: txt2img, ids } = Graph.compile(")
      assert.include(source, "`txt2img` is the workflow")
    })
  )
})

// Nodes of a class the specs lack, which the module names after their titles.
const titled = (titles: ReadonlyArray<string>): Record<string, ApiWorkflow.ApiNode> =>
  Record.fromEntries(
    Array.map(titles, (title, index) => [`${index + 1}`, { class_type: "Note", inputs: {}, _meta: { title } }])
  )

describe("GraphCodegen names", () => {
  it.effect("names a node from its title, as camelCase, numbering a name that is taken", () =>
    Effect.gen(function* () {
      const { source } = yield* GraphCodegen.generate(
        titled(["Load Checkpoint", "Load Checkpoint", "SD3", "SD3", "Image Save|pysssss", "CLIP Text Encode (Prompt)"]),
        {}
      )
      assert.deepStrictEqual(boundNames(source), [
        "loadCheckpoint",
        "loadCheckpoint2",
        "sd3",
        "sd3_2",
        "imageSavePysssss",
        "clipTextEncodePrompt"
      ])
    })
  )

  it.effect("never takes a reserved word, the exports' names or CommonJS's, or a leading digit", () =>
    Effect.gen(function* () {
      const { source } = yield* GraphCodegen.generate(
        titled(["delete", "graph", "workflow", "ids", "3D model", "Graph", "Nodes", "exports"]),
        {}
      )
      assert.deepStrictEqual(boundNames(source), [
        "delete2",
        "graph",
        "workflow2",
        "ids2",
        "_3DModel",
        "graph2",
        "nodes",
        "exports2"
      ])
    })
  )

  it.effect("names a node from its class when its title has no letter or digit, and `node` when neither has", () =>
    Effect.gen(function* () {
      const { source } = yield* GraphCodegen.generate(
        {
          "1": { class_type: "Note", inputs: {}, _meta: { title: "!!!" } },
          "2": { class_type: "+++", inputs: {} }
        },
        {}
      )
      assert.deepStrictEqual(boundNames(source), ["note", "node"])
    })
  )

  it.effect("keeps the words of a long title that fit in 40 characters", () =>
    Effect.gen(function* () {
      const { source } = yield* GraphCodegen.generate(
        titled([
          "Upscale the image by a factor of two before it is saved",
          "Supercalifragilisticexpialidociousandthensomemorewords"
        ]),
        {}
      )
      assert.deepStrictEqual(boundNames(source), [
        "upscaleTheImageByAFactorOfTwoBeforeItIs",
        "supercalifragilisticexpialidociousandthe"
      ])
    })
  )

  it.effect("reaches a class whose name is no identifier, or a reserved one, as the node module exports it", () =>
    Effect.gen(function* () {
      const specs = Record.fromEntries(
        Array.map(["Image Save|pysssss", "delete", "generatedFrom", 'a"b'], (classType) => [
          classType,
          NodeSpec.fromDefinition(classType, {
            name: classType,
            input: { required: { image: ["IMAGE", {}] } },
            output: [],
            output_node: true
          })
        ])
      )
      const workflow: Record<string, ApiWorkflow.ApiNode> = {
        "1": { class_type: "Image Save|pysssss", inputs: { image: ["5", 0] }, _meta: { title: "Image Save|pysssss" } },
        "2": { class_type: "delete", inputs: { image: ["5", 0] }, _meta: { title: "delete" } },
        "3": { class_type: "generatedFrom", inputs: { image: ["5", 0] }, _meta: { title: "generatedFrom" } },
        "4": { class_type: 'a"b', inputs: { image: ["5", 0] }, _meta: { title: 'a"b' } },
        "5": { class_type: "LoadImage", inputs: { image: "cat.png" }, _meta: { title: "Load Image" } }
      }
      const loadImage = Record.filter(yield* samples, (_, name) => name === "LoadImage")
      const built = yield* rebuild(workflow, { ...specs, ...loadImage })
      assert.include(built.source, 'Nodes["Image Save|pysssss"]({ image })')
      assert.include(built.source, "Nodes.delete({ image })")
      assert.include(built.source, "Nodes.generatedFrom1({ image })")
      assert.include(built.source, `Nodes['a"b']({ image })`)
      assert.deepStrictEqual(built.unchecked, [])
      assert.deepStrictEqual(canonical(built.workflow), canonical(workflow))
      assert.deepStrictEqual(canonical(built.workflow), canonical(workflow))
    })
  )
})

describe("GraphCodegen values", () => {
  it.effect("checks a VAE's name as a file's when the server it was read from has none", () =>
    Effect.gen(function* () {
      const specs = {
        VAELoader: NodeSpec.fromDefinition("VAELoader", {
          name: "VAELoader",
          input: { required: { vae_name: [["pixel_space"]] } },
          output: ["VAE"]
        })
      }
      const workflow: Record<string, ApiWorkflow.ApiNode> = {
        "1": { class_type: "VAELoader", inputs: { vae_name: "made-up.safetensors" }, _meta: { title: "VAELoader" } }
      }
      const built = yield* rebuild(workflow, specs)
      assert.include(built.source, 'Nodes.VAELoader({ vae_name: "made-up.safetensors" })')
      assert.deepStrictEqual(built.unchecked, [])
      assert.deepStrictEqual(canonical(built.workflow), canonical(workflow))
    })
  )

  it.effect("writes a list as the list, and other JSON as it is", () =>
    Effect.gen(function* () {
      const workflow: Record<string, ApiWorkflow.ApiNode> = {
        "1": {
          class_type: "Note",
          inputs: {
            points: {
              __value__: [
                [0, 0],
                [0.5, 0.6],
                [1, 1]
              ]
            },
            sizes: { __value__: [512, 768] },
            settings: { mode: "fast", steps: [1, 2] },
            nothing: null
          },
          _meta: { title: "Note" }
        }
      }
      const built = yield* rebuild(workflow, {})
      // The formatter breaks a list of several lists of more than one item.
      assert.include(built.source, "  points: [\n    [0, 0],\n    [0.5, 0.6],\n    [1, 1]\n  ],\n")
      assert.include(built.source, "  sizes: [512, 768],\n")
      assert.include(built.source, '  settings: { mode: "fast", steps: [1, 2] },\n')
      assert.include(built.source, "  nothing: null\n")
      assert.deepStrictEqual(canonical(built.workflow), canonical(workflow))
    })
  )

  it.effect("quotes a string as the formatter does, with invisible characters as escapes", () =>
    Effect.gen(function* () {
      const workflow: Record<string, ApiWorkflow.ApiNode> = {
        "1": {
          class_type: "Note",
          inputs: { said: 'say "hi"', both: `"it's"`, hidden: "a\u{200B}b", line: "one\ntwo" },
          _meta: { title: "Note" }
        }
      }
      const built = yield* rebuild(workflow, {})
      const escape = "\\u"
      assert.include(built.source, `said: 'say "hi"'`)
      assert.include(built.source, `both: '"it\\'s"'`)
      assert.include(built.source, `hidden: "a${escape}200Bb"`)
      assert.include(built.source, 'line: "one\\ntwo"')
      assert.deepStrictEqual(canonical(built.workflow), canonical(workflow))
    })
  )

  it.effect("writes a whole number past 2^53 as the exact value it holds", () =>
    Effect.gen(function* () {
      // ComfyUI's largest seed, 2^64 - 1, which JSON reads as 2^64.
      const workflow: Record<string, ApiWorkflow.ApiNode> = {
        "1": { class_type: "Note", inputs: { seed: Number("18446744073709551615") }, _meta: { title: "Note" } }
      }
      const built = yield* rebuild(workflow, {})
      assert.include(built.source, "seed: 18446744073709551616")
      assert.deepStrictEqual(canonical(built.workflow), canonical(workflow))
    })
  )
})

describe("GraphCodegen classes it cannot check", () => {
  it.effect("writes a class the specs lack with Graph.unchecked, reading its outputs by slot", () =>
    Effect.gen(function* () {
      const workflow: Record<string, ApiWorkflow.ApiNode> = {
        "1": { class_type: "MadeUp", inputs: { strength: 2 }, _meta: { title: "Made Up" } },
        "2": { class_type: "SaveImage", inputs: { images: ["1", 1], filename_prefix: "x" }, _meta: { title: "Save" } }
      }
      const built = yield* rebuild(workflow, yield* samples)
      assert.include(
        built.source,
        '\n// Not checked: "MadeUp" is not in the node list.\nconst madeUp = Graph.unchecked("MadeUp", { strength: 2 }, "Made Up")\n'
      )
      assert.include(built.source, "images: madeUp.output(1)")
      assert.deepStrictEqual(built.unchecked, [
        { nodeId: "1", classType: "MadeUp", reason: '"MadeUp" is not in the node list' }
      ])
      assert.deepStrictEqual(built.ids, { save: "2" })
      assert.deepStrictEqual(canonical(built.workflow), canonical(workflow))
    })
  )

  it.effect("keeps a class name with a line ending in it inside the comment", () =>
    Effect.gen(function* () {
      const endings = ["\r", "\r\n", "\n", "\u2028", "\u2029"]
      yield* Effect.forEach(endings, (ending) =>
        Effect.gen(function* () {
          const classType = `Evil${ending}throw 1 //`
          // The node list has the class, and the node leaves out the input it needs.
          const specs = yield* specsOf({
            [classType]: { input: { required: { seed: ["INT", {}] } }, output: [], name: classType }
          })
          const { source, unchecked, workflow } = yield* rebuild({ "1": { class_type: classType, inputs: {} } }, specs)
          assert.strictEqual(unchecked.length, 1)
          assert.strictEqual(workflow["1"]?.class_type, classType)
          assert.notInclude(source, "\r")
          assert.include(source, "\n// throw 1 //")
        })
      )
    })
  )

  it.effect("leaves invisible characters out of the names it makes", () =>
    Effect.gen(function* () {
      const { source } = yield* GraphCodegen.generate(
        { "1": { class_type: "Load\uFE0FImage\u200D", inputs: {} } },
        {},
        { name: "my\u200Dflow" }
      )
      assert.include(source, "const loadImage = Graph.unchecked(")
      assert.include(source, "workflow: my_flow, ids }")
      assert.notInclude(source, "\u200D")
    })
  )

  it.effect("writes a quoted key whose value is the same text in full", () =>
    Effect.gen(function* () {
      const inputs = { "a-b": "a-b", "": "", "slot.x": "slot.x", plain: "plain" }
      const { source, workflow } = yield* rebuild({ "1": { class_type: "MadeUp", inputs } }, yield* samples)
      assert.deepStrictEqual(workflow["1"]?.inputs, inputs)
      assert.include(source, '"a-b": "a-b"')
    })
  )

  it.effect("writes with Graph.unchecked, and says why, a node its class would not take or send as it is", () =>
    Effect.gen(function* () {
      const loader = {
        class_type: "CheckpointLoaderSimple",
        inputs: { ckpt_name: "a.safetensors" },
        _meta: { title: "Loader" }
      }
      const cases: ReadonlyArray<readonly [node: ApiWorkflow.ApiNode, reason: string]> = [
        [
          { class_type: "LoadImage", inputs: { image: "cat.png", extra: 1 } },
          'the workflow gives "extra", which LoadImage does not declare'
        ],
        [
          { class_type: "EmptyLatentImage", inputs: { width: "wide", height: 512, batch_size: 1 } },
          'EmptyLatentImage does not take "wide" for "width"'
        ],
        [
          { class_type: "CLIPTextEncode", inputs: { clip: ["9", 0] } },
          'the workflow leaves out "text", which CLIPTextEncode needs'
        ],
        [
          { class_type: "CLIPTextEncode", inputs: { text: "a cat", clip: ["9", 0] } },
          '"clip" takes CLIP, and its link gives MODEL'
        ],
        [
          { class_type: "EmptyLatentImage", inputs: { height: 512, batch_size: 1 } },
          'the workflow leaves out "width", which EmptyLatentImage would send as 512'
        ]
      ]
      for (const [node, reason] of cases) {
        const workflow: Record<string, ApiWorkflow.ApiNode> = {
          "9": loader,
          "1": { ...node, _meta: { title: "Node" } }
        }
        const built = yield* rebuild(workflow, yield* samples)
        assert.deepStrictEqual(built.unchecked, [{ nodeId: "1", classType: node.class_type, reason }])
        assert.include(built.source, `// Not checked: ${reason}.\n`)
        assert.include(built.source, `Graph.unchecked("${node.class_type}", `)
        assert.deepStrictEqual(canonical(built.workflow), canonical(workflow))
      }
    })
  )

  it.effect("leaves out a value the class sends anyway, and with omitDefaults lets it send one left out", () =>
    Effect.gen(function* () {
      const workflow: Record<string, ApiWorkflow.ApiNode> = {
        "1": { class_type: "EmptyLatentImage", inputs: { width: 512, height: 768, batch_size: 1 } },
        "2": { class_type: "EmptyLatentImage", inputs: { width: 512, height: 512, batch_size: 1 } }
      }
      const exact = yield* rebuild(workflow, yield* samples)
      assert.include(exact.source, "Nodes.EmptyLatentImage({ height: 768 })\n")
      assert.include(exact.source, "Nodes.EmptyLatentImage()\n")
      assert.deepStrictEqual(
        Array.map(Record.values(exact.workflow), (node) => node.inputs),
        Array.map(Record.values(workflow), (node) => node.inputs)
      )

      const seen = yield* rebuild(workflow, yield* samples, {
        keepDefault: (nodeId, input) => nodeId === "1" && input !== "batch_size"
      })
      assert.include(seen.source, "Nodes.EmptyLatentImage({ width: 512, height: 768 })\n")
      assert.include(seen.source, "Nodes.EmptyLatentImage()\n")

      const built = yield* rebuild(yield* sampleUpscale, yield* samples, { omitDefaults: true })
      assert.deepStrictEqual(built.unchecked, [])
      assert.include(built.source, "const upscale = Nodes.ImageScaleBy({ image: photo, ")
      // The workflow it builds holds the default `sharpen` sends.
      const scaled = Array.filter(Record.values(built.workflow), (node) => node.class_type === "ImageScaleBy")
      assert.deepStrictEqual(
        Array.map(scaled, (node) => node.inputs),
        [{ image: ["1", 0], upscale_method: "area", scale_by: 2, sharpen: false }]
      )
    })
  )
})

const problems = (workflow: Readonly<Record<string, ApiWorkflow.ApiNode>>) =>
  Effect.map(
    Effect.flip(Effect.flatMap(samples, (specs) => GraphCodegen.generate(workflow, specs))),
    (failure) => failure.problems
  )

describe("GraphCodegen failures", () => {
  it.effect("refuses nodes that read from each other in a loop, each loop once", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* problems({
          "1": { class_type: "ImageInvert", inputs: { image: ["2", 0] } },
          "2": { class_type: "ImageInvert", inputs: { image: ["1", 0] } },
          // Reads from the loop, but is not in it.
          "3": { class_type: "ImageInvert", inputs: { image: ["1", 0] } },
          "4": { class_type: "ImageInvert", inputs: { image: ["4", 0] } },
          "5": { class_type: "LoadImage", inputs: { image: "cat.png" } }
        }),
        [
          { _tag: "Loop", nodes: ["1", "2"] },
          { _tag: "Loop", nodes: ["4"] }
        ]
      )
    })
  )

  it.effect("refuses a link to a node or an output the workflow lacks, and a list that is no link", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* problems({
          "1": { class_type: "LoadImage", inputs: { image: "cat.png" } },
          "2": {
            class_type: "SaveImage",
            inputs: { images: ["7", 0], mask: ["1", 2], one: ["1"], named: ["1", "IMAGE"], negative: ["1", -1] }
          }
        }),
        [
          { _tag: "MalformedLink", nodeId: "2", input: "one" },
          { _tag: "MalformedLink", nodeId: "2", input: "named" },
          { _tag: "MalformedLink", nodeId: "2", input: "negative" },
          { _tag: "MissingSource", nodeId: "2", input: "images", source: "7" },
          {
            _tag: "MissingOutput",
            nodeId: "2",
            input: "mask",
            source: "1",
            sourceClass: "LoadImage",
            slot: 2,
            outputs: 2
          }
        ]
      )
    })
  )

  it.effect("fails with every problem, each described in its message", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        GraphCodegen.generate(
          {
            "1": { class_type: "ImageInvert", inputs: { image: ["1", 0] } },
            "2": { class_type: "ImageInvert", inputs: { image: ["8", 0] } }
          },
          {}
        )
      )
      assert.instanceOf(failure, GraphCodegen.InvalidWorkflow)
      assert.strictEqual(
        failure.message,
        "Node 2's image links to node 8, which the workflow does not have. Link it to a node it has.\nNode 1 reads from itself, which ComfyUI cannot run. Break the loop."
      )
    })
  )

  it("describes each problem", () => {
    const { Loop, MissingOutput, MalformedLink } = GraphCodegen.Problem.cases
    assert.strictEqual(
      GraphCodegen.describeProblem(
        MissingOutput.make({ nodeId: "3", input: "model", source: "4", sourceClass: "LoadImage", slot: 2, outputs: 1 })
      ),
      "Node 3's model links to output 2 of node 4, but LoadImage has 1 output, numbered from 0."
    )
    assert.strictEqual(
      GraphCodegen.describeProblem(MalformedLink.make({ nodeId: "3", input: "sizes" })),
      'Node 3\'s sizes holds a list that is not a link ([node, output]). ComfyUI reads every list as a link; send a list value as { "__value__": [...] }.'
    )
    assert.strictEqual(
      GraphCodegen.describeProblem(Loop.make({ nodes: ["1", "2"] })),
      "Nodes 1, 2 read from each other in a loop, which ComfyUI cannot run. Break the loop."
    )
  })
})

/**
 * Classes with each of ComfyUI's V3 dynamic inputs, as object_info lists them,
 * cut short: an Autogrow that numbers its copies (BatchImagesNode's images)
 * and one that names them, a DynamicCombo whose options add inputs or none
 * (SaveImageAdvanced's format), and a DynamicGroup (LoadLoraModel's loras).
 * fixtures/decompiled/dynamic/nodes.ts is what NodeCodegen writes for them,
 * formatted.
 */
export const dynamicClasses = {
  CheckpointLoaderSimple: {
    name: "CheckpointLoaderSimple",
    display_name: "Load Checkpoint",
    input: { required: { ckpt_name: [["model.safetensors"], {}] } },
    output: ["MODEL", "CLIP", "VAE"],
    output_name: ["MODEL", "CLIP", "VAE"]
  },
  LoadImage: {
    name: "LoadImage",
    display_name: "Load Image",
    input: { required: { image: [["cat.png", "dog.png"], { image_upload: true }] } },
    output: ["IMAGE", "MASK"],
    output_name: ["IMAGE", "MASK"]
  },
  BatchImages: {
    name: "BatchImages",
    display_name: "Batch Images",
    input: {
      required: {
        images: [
          "COMFY_AUTOGROW_V3",
          { template: { input: { required: { image: ["IMAGE", {}] } }, prefix: "image", min: 1, max: 8 } }
        ]
      }
    },
    output: ["IMAGE"]
  },
  Blend: {
    name: "Blend",
    input: {
      required: {
        image: ["IMAGE", {}],
        weights: [
          "COMFY_AUTOGROW_V3",
          {
            template: {
              input: { required: { weight: ["FLOAT", { default: 1 }] } },
              names: ["shadows", "highlights"],
              min: 0
            }
          }
        ]
      }
    },
    output: ["IMAGE"]
  },
  Curves: {
    name: "Curves",
    input: {
      required: {
        image: ["IMAGE", {}],
        preset: [["linear", "contrast"], { default: "linear" }],
        strength: ["FLOAT", { default: 1, min: 0, max: 2 }]
      }
    },
    output: ["IMAGE"]
  },
  LoraStack: {
    name: "LoraStack",
    display_name: "LoRA Stack",
    input: {
      required: {
        model: ["MODEL", {}],
        loras: [
          "COMFY_DYNAMICGROUP_V3",
          {
            template: { required: { lora_name: ["COMBO", { options: [] }], strength: ["FLOAT", { default: 1 }] } },
            min: 1,
            max: 4
          }
        ]
      }
    },
    output: ["MODEL"]
  },
  SaveImageAdvanced: {
    name: "SaveImageAdvanced",
    display_name: "Save Image (Advanced)",
    input: {
      required: {
        images: ["IMAGE", {}],
        filename_prefix: ["STRING", { default: "ComfyUI" }],
        format: [
          "COMFY_DYNAMICCOMBO_V3",
          {
            options: [
              {
                key: "png",
                inputs: { required: { bit_depth: ["COMBO", { default: "8-bit", options: ["8-bit", "16-bit"] }] } }
              },
              { key: "webp", inputs: { required: {} } }
            ]
          }
        ]
      }
    },
    output: [],
    output_node: true
  }
}

/**
 * A workflow of `dynamicClasses`, out of order, and a class they lack: the
 * module in fixtures/decompiled/dynamic was written from it.
 */
export const dynamicWorkflow: Record<string, ApiWorkflow.ApiNode> = {
  "1": {
    class_type: "BatchImages",
    inputs: { "images.image0": ["11", 0], "images.image2": ["12", 0] },
    _meta: { title: "Batch Images" }
  },
  "2": {
    class_type: "Blend",
    inputs: { image: ["1", 0], "weights.highlights": 0.5 },
    _meta: { title: "Blend" }
  },
  "3": {
    class_type: "Curves",
    inputs: { image: ["2", 0], preset: "contrast", strength: 1.5 },
    _meta: { title: "Curves" }
  },
  "4": {
    class_type: "SaveImageAdvanced",
    inputs: { images: ["3", 0], filename_prefix: "curves", format: "png", "format.bit_depth": "16-bit" },
    _meta: { title: "Save PNG" }
  },
  "5": {
    class_type: "SaveImageAdvanced",
    inputs: { images: ["3", 0], filename_prefix: "curves", format: "webp" },
    _meta: { title: "Save WebP" }
  },
  "7": {
    class_type: "LoraStack",
    inputs: {
      model: ["10", 0],
      "loras.0.lora_name": "detail.safetensors",
      "loras.0.strength": 0.8,
      "loras.1.lora_name": "style.safetensors",
      "loras.1.strength": 0.4
    },
    _meta: { title: "LoRA Stack" }
  },
  "8": {
    class_type: "Upscale (Custom)",
    inputs: {
      image: ["3", 0],
      sizes: {
        __value__: [
          [512, 512],
          [1024, 1024]
        ]
      },
      note: 'A "sharper" look, with a\u{200B}hidden break'
    },
    _meta: { title: "Upscale (Custom)" }
  },
  "10": {
    class_type: "CheckpointLoaderSimple",
    inputs: { ckpt_name: "model.safetensors" },
    _meta: { title: "Load Checkpoint" }
  },
  "11": { class_type: "LoadImage", inputs: { image: "cat.png" }, _meta: { title: "Cat" } },
  "12": { class_type: "LoadImage", inputs: { image: "dog.png" }, _meta: { title: "Dog" } }
}

describe("GraphCodegen fixtures", () => {
  it.effect("wrote fixtures/decompiled/txt2img.ts and upscale.ts from the samples", ({ expect }) =>
    Effect.gen(function* () {
      // If this fails after a change to the generator, check the change in the
      // files' diff, and run vitest with -u to write them again.
      const options = { importFrom: "../../../src/graph/index.ts", nodesFrom: "../nodes.ts" }
      const written = yield* GraphCodegen.generate(yield* sampleTxt2img, yield* samples, options)
      yield* Effect.promise(() => expect(written.source).toMatchFileSnapshot("../fixtures/decompiled/txt2img.ts"))
      const scaled = yield* GraphCodegen.generate(yield* sampleUpscale, yield* samples, options)
      yield* Effect.promise(() => expect(scaled.source).toMatchFileSnapshot("../fixtures/decompiled/upscale.ts"))
    })
  )

  it.effect("wrote fixtures/decompiled/dynamic from the dynamic classes and their workflow", ({ expect }) =>
    Effect.gen(function* () {
      const specs = yield* specsOf(dynamicClasses)
      const graphFrom = "../../../../src/graph/index.ts"
      // If this fails after a change to NodeCodegen, write nodes.ts again with
      // NodeCodegen.generate(specs, { importFrom: graphFrom }), and format it.
      assert.deepStrictEqual(
        DynamicNodes.generatedFrom.hashes,
        NodeCodegen.generate(specs, { importFrom: graphFrom }).hashes
      )
      const written = yield* GraphCodegen.generate(dynamicWorkflow, specs, { importFrom: graphFrom })
      yield* Effect.promise(() =>
        expect(written.source).toMatchFileSnapshot("../fixtures/decompiled/dynamic/workflow.ts")
      )
    })
  )
})

// The code at a span, and the nodes with the code of each of their spans.
const codeAt = (source: string, { end, start }: GraphCodegen.Span) => String.slice(source, start, end)
const spansOf = ({ nodes, source }: GraphCodegen.Generated) =>
  Array.map(nodes, ({ inputs, names, nodeId }) => ({
    nodeId,
    names: Array.map(names, (name) => [codeAt(source, name), name.output]),
    inputs: Array.map(inputs, (input) => [input.key, codeAt(source, input), codeAt(source, input.value)])
  }))

// The same without the line endings and spaces in the inputs' code.
const compact = (generated: GraphCodegen.Generated) =>
  Array.map(spansOf(generated), (node) => ({
    ...node,
    inputs: Array.map(node.inputs, (code) => Array.map(code, (each) => String.replaceAll(each ?? "", /\s+/gu, "")))
  }))

describe("GraphCodegen spans", () => {
  it.effect("say where each node, name and input stands", () =>
    Effect.gen(function* () {
      const generated = yield* GraphCodegen.generate(yield* sampleTxt2img, yield* samples)
      const spans = spansOf(generated)
      assert.deepStrictEqual(Option.getOrThrow(Array.head(spans)), {
        nodeId: "4",
        names: [
          ["model", Option.some(0)],
          ["clip", Option.some(1)],
          ["vae", Option.some(2)]
        ],
        inputs: [["ckpt_name", 'ckpt_name: "v1-5-pruned-emaonly.safetensors"', '"v1-5-pruned-emaonly.safetensors"']]
      })
      assert.deepStrictEqual(Option.getOrThrow(Array.findFirst(spans, ({ nodeId }) => nodeId === "3")), {
        nodeId: "3",
        names: [["kSampler", Option.none()]],
        // The rest of its inputs hold their defaults, which are left out.
        inputs: [
          ["model", "model", "model"],
          ["seed", "seed: 156680208700286", "156680208700286"],
          ["positive", "positive", "positive"],
          ["negative", "negative", "negative"],
          ["latent_image", "latent_image: emptyLatentImage", "emptyLatentImage"]
        ]
      })
      assert.deepStrictEqual(
        Array.map(generated.nodes, (node) => codeAt(generated.source, node)),
        Array.filter(String.split(generated.source, "\n"), (line) => String.startsWith(line, "const "))
      )
    })
  )

  it.effect("find the inputs of dynamic ones inside them, by the workflow's keys", () =>
    Effect.gen(function* () {
      const specs = yield* specsOf(dynamicClasses)
      const generated = yield* GraphCodegen.generate(dynamicWorkflow, specs)
      const written = Record.fromEntries(
        Array.flatMap(spansOf(generated), ({ inputs, nodeId }) =>
          Array.map(inputs, ([key, ...code]) => [`${nodeId} ${key}`, code] as const)
        )
      )
      const [stack, batch, png] = Array.map(["LoraStack", "BatchImages", "SaveImageAdvanced"], (name) =>
        Option.getOrThrow(
          Array.findFirst(Record.keys(dynamicWorkflow), (id) =>
            Option.exists(Record.get(dynamicWorkflow, id), ({ class_type }) => class_type === name)
          )
        )
      )
      assert.deepStrictEqual(Record.get(written, `${stack} loras.1.strength`), Option.some(["strength: 0.4", "0.4"]))
      // A copy is an item of the list, so it has no name in the code.
      assert.deepStrictEqual(Record.get(written, `${batch} images.image0`), Option.some(["cat", "cat"]))
      assert.deepStrictEqual(
        Record.get(written, `${png} format`),
        Option.some(['format: { png: { bit_depth: "16-bit" } }', '{ png: { bit_depth: "16-bit" } }'])
      )
      assert.deepStrictEqual(
        Record.get(written, `${png} format.bit_depth`),
        Option.some(['bit_depth: "16-bit"', '"16-bit"'])
      )
      // The comment on a node that is not checked is not part of it.
      const unchecked = Option.getOrThrow(Array.last(generated.nodes))
      assert.isTrue(String.startsWith(codeAt(generated.source, unchecked), "const upscaleCustom = Graph.unchecked("))
    })
  )

  it.effect("are of the same nodes and inputs when lines have fewer columns", () =>
    Effect.gen(function* () {
      const specs = yield* specsOf(dynamicClasses)
      const wide = yield* GraphCodegen.generate(dynamicWorkflow, specs)
      const narrow = yield* GraphCodegen.generate(dynamicWorkflow, specs, { width: 48 })
      assert.isTrue(Array.some(String.split(wide.source, "\n"), (line) => line.length > 80))
      assert.deepStrictEqual(compact(narrow), compact(wide))
      assert.include(
        narrow.source,
        `const curves = Nodes.Curves({
  image: blend,
  preset: "contrast",
  strength: 1.5
})`
      )
      // A call with no room after the name of its node goes below it.
      const tight = yield* GraphCodegen.generate(dynamicWorkflow, specs, { width: 36 })
      assert.include(tight.source, "const batchImages =\n  Nodes.BatchImages({\n")
    })
  )

  it.effect("name a node rather than its outputs when a line has no room for their names", () =>
    Effect.gen(function* () {
      const narrow = yield* GraphCodegen.generate(yield* sampleTxt2img, yield* samples, { width: 60 })
      assert.deepStrictEqual(
        Option.map(Array.head(spansOf(narrow)), ({ names }) => names),
        Option.some([["checkpointLoaderSimple", Option.none()]])
      )
      assert.include(narrow.source, "vae: checkpointLoaderSimple.VAE")
    })
  )

  it.effect("break a class's name in brackets off when it has no room, as the formatter does", () =>
    Effect.gen(function* () {
      const classType = "Image Save|a class of a pack with a long name"
      const specs = yield* specsOf({
        [classType]: { name: classType, input: { required: { quality: ["INT", {}] } }, output: [], output_node: true },
        [`${classType}, bare`]: { name: `${classType}, bare`, input: {}, output: [], output_node: true }
      })
      const generated = yield* GraphCodegen.generate(
        {
          "1": { class_type: classType, inputs: { quality: 90 }, _meta: { title: "Save" } },
          "2": { class_type: `${classType}, bare`, inputs: {}, _meta: { title: `${classType}, bare` } }
        },
        specs,
        { width: 66 }
      )
      const [save, bare] = Array.map(generated.nodes, (node) => codeAt(generated.source, node))
      assert.strictEqual(save, `const save = Nodes[\n  "${classType}"\n]({ quality: 90 }, "Save")`)
      // A call that is given nothing goes below the name of its node.
      assert.strictEqual(bare, `const imageSaveAClassOfAPackWithALongNameBare =\n  Nodes["${classType}, bare"]()`)
    })
  )
})

// A node's class and title.
const classOf = (workflow: Readonly<Record<string, ApiWorkflow.ApiNode>>, id: string) =>
  Option.map(Record.get(workflow, id), (node) => [node.class_type, titleOf(node)])

describe("GraphCodegen fixtures as code", () => {
  it.effect("build the workflows they were written from", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(canonical(Txt2img.workflow), canonical(yield* sampleTxt2img))
      assert.deepStrictEqual(canonical(Upscale.workflow), canonical(yield* sampleUpscale))
      assert.deepStrictEqual(canonical(Dynamic.workflow), canonical(dynamicWorkflow))
    })
  )

  it("give the ids of the nodes no node reads", () => {
    assert.deepStrictEqual(Record.keys(Txt2img.ids), ["saveImage"])
    assert.deepStrictEqual(classOf(Txt2img.workflow, Txt2img.ids.saveImage), Option.some(["SaveImage", "Save Image"]))
    assert.deepStrictEqual(classOf(Upscale.workflow, Upscale.ids.small), Option.some(["SaveImage", "Small"]))
    assert.deepStrictEqual(Record.keys(Dynamic.ids), ["loraStack", "savePNG", "saveWebP", "upscaleCustom"])
  })
})
