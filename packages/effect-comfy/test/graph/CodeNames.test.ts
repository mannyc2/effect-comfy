/** The names that a workflow's code gives its nodes and their outputs, and those it reaches their classes by. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Record, String } from "effect"
import { GraphCodegen } from "../../src/graph/index.ts"
import { classOf, type Declared } from "../classes.ts"
import { canonical } from "./canonical.ts"
import { asCode } from "./written.ts"

// The names that the statements declare, in order.
const names = ({ nodes }: GraphCodegen.Generated) =>
  Array.flatMap(nodes, (node) => Array.map(node.names, ({ name }) => name))

describe("A node is named", () => {
  it.effect.each<readonly [what: string, titles: ReadonlyArray<string>, names: ReadonlyArray<string>]>([
    [
      "after its title, in camelCase",
      ["Load Checkpoint", "Image Save|pysssss", "CLIP Text Encode (Prompt)", "KSampler", "VAE", "snake_case"],
      ["loadCheckpoint", "imageSavePysssss", "clipTextEncodePrompt", "kSampler", "vae", "snakeCase"]
    ],
    ["in any script", ["正向提示", "Größe ändern", "Запрос"], ["正向提示", "größeÄndern", "запрос"]],
    [
      "with a number when the name is taken",
      ["Load", "Load", "load", "SD3", "SD3"],
      ["load", "load2", "load3", "sd3", "sd3_2"]
    ],
    ["with a number when the name is a reserved word", ["delete", "string"], ["delete2", "string2"]],
    [
      "with a number when the module has another use for the name",
      ["workflow", "ids", "Graph", "graph", "Nodes"],
      ["workflow2", "ids2", "graph", "graph2", "nodes"]
    ],
    // A module compiled to CommonJS cannot declare these.
    ["with a number when Node has another use for the name", ["exports", "require"], ["exports2", "require2"]],
    ["with a _ before a digit", ["3D model"], ["_3DModel"]],
    // The first is 40 characters long. The second ends where a word does not fit, though one after it would.
    [
      "after the words of a long title that fit in 40 characters",
      ["Upscale the image by a factor of two practically", "Upscale the image by a factor of two considerably now"],
      ["upscaleTheImageByAFactorOfTwoPractically", "upscaleTheImageByAFactorOfTwo"]
    ],
    [
      "after the start of a word that is longer than that",
      ["Supercalifragilisticexpialidociousandthensomemorewords", String.repeat("𠮷", 41)],
      ["supercalifragilisticexpialidociousandthe", String.repeat("𠮷", 40)]
    ],
    [
      "without the invisible characters of its title",
      ["Load\uFE0FImage\u200D", "Zero\u200BWidth", "\ud800"],
      ["loadImage", "zeroWidth", "note"]
    ],
    ["after its class when its title has no letter or digit", ["!!!", "🎨"], ["note", "note2"]]
  ])("%s", ([, titles, expected]) =>
    Effect.gen(function* () {
      const workflow = Record.fromEntries(
        Array.map(titles, (title, index) => [`${index}`, { class_type: "Note", inputs: {}, _meta: { title } }])
      )
      assert.deepStrictEqual(names(yield* asCode(workflow, {})), expected)
    })
  )

  it.effect("node, when neither its title nor its class has a letter or digit", () =>
    Effect.gen(function* () {
      const workflow = { "1": { class_type: "+++", inputs: {}, _meta: { title: "!!!" } } }
      assert.deepStrictEqual(names(yield* asCode(workflow, {})), ["node"])
    })
  )

  it.effect("beside the outputs of others, whose names are numbered as well", () =>
    Effect.gen(function* () {
      const loader: Declared = { output: ["MODEL", "CLIP", "VAE"] }
      const specs = { Load: yield* classOf("Load", {}, loader) }
      const workflow = {
        "1": { class_type: "Load", inputs: {} },
        "2": { class_type: "Load", inputs: {} },
        "3": { class_type: "Note", inputs: { a: ["1", 0], b: ["1", 1], c: ["2", 0] }, _meta: { title: "Clip" } }
      }
      assert.deepStrictEqual(names(yield* asCode(workflow, specs)), ["model", "clip", "model2", "clip2"])
    })
  )
})

describe("The workflow is exported", () => {
  const note = { "1": { class_type: "Note", inputs: { text: "a cat" }, _meta: { title: "Note" } } }

  // What else would have that name in the module gives way.
  it.effect.each<readonly [name: string, declaration: string]>([
    ["workflow", "{ workflow, ids } = Graph.compile({ note })"],
    ["txt2img", "{ workflow: txt2img, ids } = Graph.compile({ note })"],
    ["ids", "{ workflow: ids, ids: ids1 } = Graph.compile({ note })"],
    ["Graph", "{ workflow: Graph, ids } = Graph1.compile({ note })"],
    ["note", "{ workflow: note, ids } = Graph.compile({ note2 })"]
  ])("as %s", ([name, declaration]) =>
    Effect.gen(function* () {
      const { source, workflow } = yield* asCode(note, {}, { name })
      assert.include(source, `\nexport const ${declaration}\n`)
      assert.deepStrictEqual(workflow, note)
    })
  )

  it.effect.each<readonly [name: string, exported: string]>([
    ["my flow", "my_flow"],
    ["my\u200Dflow", "my_flow"],
    ["3d", "_3d"],
    ["delete", "delete1"]
  ])("under a name made of %j, which is no identifier", ([name, exported]) =>
    Effect.gen(function* () {
      const { source } = yield* GraphCodegen.generate(note, {}, { name })
      assert.include(source, `\nexport const { workflow: ${exported}, ids } = Graph.compile({ note })\n`)
    })
  )
})

describe("A class is reached by the name that the node module exports it under", () => {
  it.effect.each<readonly [classType: string, reached: string]>([
    ["KSampler", "Nodes.KSampler"],
    ["Image Save|pysssss", 'Nodes["Image Save|pysssss"]'],
    ['a"b', `Nodes['a"b']`],
    ["delete", "Nodes.delete"],
    ["generatedFrom", "Nodes.generatedFrom1"],
    ["Load\ud800", "Nodes.Load_"]
  ])("%j", ([classType, reached]) =>
    Effect.gen(function* () {
      const specs = { [classType]: yield* classOf(classType, {}) }
      const workflow = { "1": { class_type: classType, inputs: {}, _meta: { title: "Mine" } } }
      const { source, unchecked, workflow: built } = yield* asCode(workflow, specs)
      assert.include(source, `\nconst mine = ${reached}({}, "Mine")\n`)
      assert.deepStrictEqual(unchecked, [])
      assert.deepStrictEqual(canonical(built), canonical(workflow))
    })
  )
})
