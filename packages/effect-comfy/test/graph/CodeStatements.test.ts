/** A workflow as the statements of a module: their order, how they read each other, and what the module exports. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, Record, String } from "effect"
import { GraphCodegen, NodeCodegen } from "../../src/graph/index.ts"
import { objectInfo, txt2img, upscale } from "../../src/testing/Samples.ts"
import { classesOf, classOf, type Declared } from "../classes.ts"
import * as Dynamic from "../fixtures/decompiled/dynamic/definitions.ts"
import * as DynamicNodes from "../fixtures/decompiled/dynamic/nodes.ts"
import * as DynamicModule from "../fixtures/decompiled/dynamic/workflow.ts"
import * as Txt2img from "../fixtures/decompiled/txt2img.ts"
import * as Upscale from "../fixtures/decompiled/upscale.ts"
import { canonical, titleOf } from "./canonical.ts"
import { asCode, workflowOf } from "./written.ts"

// What a statement declares: a name for its node, or a list of names for the outputs.
const declaredBy = (source: string, { end, start }: GraphCodegen.Span) =>
  Option.getOrUndefined(String.match(String.slice(source, start, end), /^const (.+?) =/u))?.[1]

describe("A module", () => {
  // If one fails after a change to the generator, look at the change in the
  // file's diff, and run vitest with -u to write it again.
  it.effect.each<
    readonly [
      file: string,
      workflow: unknown,
      classes: unknown,
      module: { readonly workflow: unknown; readonly ids: Readonly<Record<string, string>> },
      options: GraphCodegen.Options,
      ids: ReadonlyArray<string>
    ]
  >([
    [
      "txt2img.ts",
      txt2img,
      objectInfo,
      Txt2img,
      { importFrom: "../../../src/graph/index.ts", nodesFrom: "../nodes.ts" },
      ["saveImage"]
    ],
    [
      "upscale.ts",
      upscale,
      objectInfo,
      Upscale,
      { importFrom: "../../../src/graph/index.ts", nodesFrom: "../nodes.ts" },
      ["big", "small"]
    ],
    [
      "dynamic/workflow.ts",
      Dynamic.nodes,
      Dynamic.classes,
      DynamicModule,
      { importFrom: "../../../../src/graph/index.ts" },
      ["loraStack", "savePNG", "saveWebP", "upscaleCustom"]
    ]
  ])("is fixtures/decompiled/%s, which makes the workflow it was written from", (row, { expect }) =>
    Effect.gen(function* () {
      const [file, given, classes, module, options, ids] = row
      const workflow = yield* workflowOf(given)
      const { source } = yield* GraphCodegen.generate(workflow, yield* classesOf(classes), options)
      yield* Effect.promise(() => expect(source).toMatchFileSnapshot(`../fixtures/decompiled/${file}`))
      assert.deepStrictEqual(canonical(yield* workflowOf(module.workflow)), canonical(workflow))
      assert.deepStrictEqual(Record.keys(module.ids), ids)
    })
  )

  it.effect("reads fixtures/decompiled/dynamic/nodes.ts, as it is written for those classes", () =>
    Effect.gen(function* () {
      // If this fails after a change to NodeCodegen, write nodes.ts again from
      // the classes with this `importFrom`, and format it.
      const { hashes } = NodeCodegen.generate(yield* classesOf(Dynamic.classes), {
        importFrom: "../../../../src/graph/index.ts"
      })
      assert.deepStrictEqual(DynamicNodes.generatedFrom.hashes, hashes)
    })
  )

  it.effect("is of an empty workflow as well, without the import that it does not use", () =>
    Effect.gen(function* () {
      const { source } = yield* GraphCodegen.generate({}, {})
      assert.strictEqual(
        source,
        `import { Graph } from "effect-comfy/graph"

/**
 * Written by \`comfy to-ts\` from a ComfyUI workflow. \`workflow\` is the workflow
 * these nodes make, in ComfyUI's API format, and \`ids\` the ids that the nodes
 * given have there, to find their results in a run's outputs.
 */
export const { workflow, ids } = Graph.compile({})
`
      )
      assert.deepStrictEqual((yield* asCode({}, {})).workflow, {})
    })
  )

  it.effect("imports from where it is told, and exports the workflow by the name it is given", () =>
    Effect.gen(function* () {
      const { source } = yield* GraphCodegen.generate(
        { "1": { class_type: "Save", inputs: {} } },
        { Save: yield* classOf("Save", {}) },
        { importFrom: "../graph.ts", nodesFrom: "./comfy/nodes.ts", name: "txt2img" }
      )
      assert.strictEqual(
        source,
        `import { Graph } from "../graph.ts"
import * as Nodes from "./comfy/nodes.ts"

const save = Nodes.Save()

/**
 * Written by \`comfy to-ts\` from a ComfyUI workflow. \`txt2img\` is the workflow
 * these nodes make, in ComfyUI's API format, and \`ids\` the ids that the nodes
 * given have there, to find their results in a run's outputs.
 */
export const { workflow: txt2img, ids } = Graph.compile({ save })
`
      )
    })
  )
})

describe("A statement", () => {
  it.effect.each<readonly [reads: Readonly<Record<string, ReadonlyArray<string>>>, order: ReadonlyArray<string>]>([
    [{ b: [], a: [] }, ["b", "a"]],
    [{ last: ["first"], first: [] }, ["first", "last"]],
    // A node goes as soon as it can, before the ones after it in the workflow.
    [{ last: ["first"], first: [], other: [] }, ["first", "last", "other"]],
    [{ last: ["middle", "first"], middle: ["first"], first: [] }, ["first", "middle", "last"]]
  ])("stands after the nodes it reads, and else in the workflow's order: %j", ([reads, order]) =>
    Effect.gen(function* () {
      const workflow = Record.map(reads, (sources) => ({
        class_type: "Note",
        inputs: Record.fromEntries(Array.map(sources, (source) => [`from ${source}`, [source, 0]]))
      }))
      const { nodes } = yield* GraphCodegen.generate(workflow, {})
      assert.deepStrictEqual(
        Array.map(nodes, ({ nodeId }) => nodeId),
        order
      )
    })
  )

  it.effect.each<
    readonly [
      what: string,
      source: Declared,
      title: string,
      read: ReadonlyArray<number>,
      declares: string,
      reads: ReadonlyArray<string>
    ]
  >([
    ["a node of one output, by its name", { output: ["IMAGE"] }, "Split", [0], "split", ["split"]],
    ["the first output, by a name of its own", { output: ["IMAGE", "MASK"] }, "Split", [0], "[image]", ["image"]],
    ["the first output of a node with a title, by that", { output: ["IMAGE", "MASK"] }, "Cat", [0], "[cat]", ["cat"]],
    [
      "the first outputs, by a name each",
      { output: ["IMAGE", "MASK", "INT"] },
      "Cat",
      [1, 0],
      "[image, mask]",
      ["mask", "image"]
    ],
    [
      "outputs that are not the first ones, by the class's names",
      { output: ["IMAGE", "MASK", "INT"] },
      "Cat",
      [0, 2],
      "cat",
      ["cat.IMAGE", "cat.INT"]
    ],
    [
      "an output of a node that is compiled too, by the class's name",
      { output: ["IMAGE", "MASK"], output_node: true },
      "Split",
      [0],
      "split",
      ["split.IMAGE"]
    ],
    [
      "an output that has a name, by that",
      { output: ["IMAGE", "MASK"], output_name: ["picture", "alpha channel"] },
      "Split",
      [0, 1],
      "[picture, alphaChannel]",
      ["picture", "alphaChannel"]
    ],
    [
      "an output whose name is no identifier, in brackets",
      { output: ["IMAGE", "MASK"], output_name: ["picture", "alpha channel"] },
      "Split",
      [1],
      "split",
      ['split["alpha channel"]']
    ],
    [
      "an output whose name has no letter",
      { output: ["IMAGE", "MASK"], output_name: ["*", "+"] },
      "Split",
      [0, 1],
      "[output, output2]",
      ["output", "output2"]
    ],
    ["outputs of one type, by a number", { output: ["IMAGE", "IMAGE"] }, "Split", [1], "split", ["split.IMAGE_1"]],
    // In `const [a, b] = split`, 0 and 1 would be names and not positions.
    [
      "outputs that are named by numbers, by those",
      { output: ["IMAGE", "MASK"], output_name: ["1", "0"] },
      "Split",
      [0, 1],
      "split",
      ['split["1"]', 'split["0"]']
    ]
  ])("reads %s", ([, source, title, read, declares, reads]) =>
    Effect.gen(function* () {
      const specs = {
        Split: yield* classOf("Split", {}, source),
        Take: yield* classOf("Take", { it: ["*", {}] })
      }
      const workflow = {
        "1": { class_type: "Split", inputs: {}, _meta: { title } },
        ...Record.fromEntries(
          Array.map(read, (slot, index) => [
            `${index + 2}`,
            { class_type: "Take", inputs: { it: ["1", slot] }, _meta: { title: "Take" } }
          ])
        )
      }
      const { nodes, source: code, unchecked, workflow: built } = yield* asCode(workflow, specs)
      const [split, ...takers] = nodes
      assert.strictEqual(split && declaredBy(code, split), declares)
      assert.deepStrictEqual(
        Array.map(takers, ({ inputs }) => Array.map(inputs, ({ value }) => String.slice(code, value.start, value.end))),
        Array.map(reads, (each) => [each])
      )
      assert.deepStrictEqual(unchecked, [])
      assert.deepStrictEqual(canonical(built), canonical(workflow))
    })
  )

  it.effect.each<readonly [title: string | undefined, statement: string, built: string]>([
    ["Portrait", 'const portrait = Nodes.Sampler({}, "Portrait")', "Portrait"],
    // The class gives these.
    ["Pretty Sampler", "const sampler = Nodes.Sampler()", "Pretty Sampler"],
    [undefined, "const sampler = Nodes.Sampler()", "Pretty Sampler"],
    ["", 'const sampler = Nodes.Sampler({}, "")', ""]
  ])("keeps the title %j when it is the node's own", ([title, statement, built]) =>
    Effect.gen(function* () {
      const specs = { Sampler: yield* classOf("Sampler", {}, { display_name: "Pretty Sampler" }) }
      const workflow = { "1": { class_type: "Sampler", inputs: {}, ...(title !== undefined && { _meta: { title } }) } }
      const { source, workflow: made } = yield* asCode(workflow, specs)
      assert.include(source, `\n${statement}\n`)
      assert.strictEqual(made["1"] && titleOf(made["1"]), built)
    })
  )

  it.effect("is compiled when its class is an output node or no node reads it, and has its new id by name", () =>
    Effect.gen(function* () {
      const picture: Declared = { output: ["IMAGE"] }
      const specs = {
        Load: yield* classOf("Load", {}, picture),
        Show: yield* classOf("Show", { it: ["IMAGE", {}] }, { ...picture, output_node: true }),
        Invert: yield* classOf("Invert", { it: ["IMAGE", {}] }, picture)
      }
      const { exports, source } = yield* asCode(
        {
          "31": { class_type: "Load", inputs: {} },
          "32": { class_type: "Show", inputs: { it: ["31", 0] } },
          "33": { class_type: "Invert", inputs: { it: ["32", 0] } },
          "34": { class_type: "Lost", inputs: {} }
        },
        specs
      )
      assert.include(source, "= Graph.compile({ show, invert, lost })\n")
      assert.deepStrictEqual(exports["ids"], { show: "2", invert: "3", lost: "4" })
    })
  )
})
