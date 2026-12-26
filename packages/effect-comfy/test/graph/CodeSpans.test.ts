/** Where a workflow's nodes, their names and their inputs stand in its code. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, Record, String } from "effect"
import { GraphCodegen } from "../../src/graph/index.ts"
import { objectInfo, txt2img } from "../../src/testing/Samples.ts"
import { classesOf } from "../classes.ts"
import * as Dynamic from "../fixtures/decompiled/dynamic/definitions.ts"
import { workflowOf } from "./written.ts"

const sample = Effect.all([workflowOf(txt2img), classesOf(objectInfo)])
const dynamic = Effect.map(classesOf(Dynamic.classes), (specs) => [Dynamic.nodes, specs] as const)

// Each node with the code at each of its spans.
const spelled = ({ nodes, source }: GraphCodegen.Generated) => {
  const at = ({ end, start }: GraphCodegen.Span) => String.slice(source, start, end)
  return Array.map(nodes, (node) => ({
    nodeId: node.nodeId,
    code: at(node),
    names: Array.map(node.names, (span) => [span.name, at(span), Option.getOrNull(span.output)] as const),
    inputs: Array.map(node.inputs, (input) => [input.key, at(input), at(input.value)] as const)
  }))
}

// Without what the formatter adds where it breaks a line.
const squeezed = (generated: GraphCodegen.Generated) =>
  Array.map(spelled(generated), ({ inputs, names, nodeId }) => ({
    nodeId,
    names,
    inputs: Array.map(inputs, (code) => Array.map(code, (each) => String.replaceAll(each, /\s+/gu, "")))
  }))

describe("A generated module says where", () => {
  it.effect.each<
    readonly [
      nodeId: string,
      names: ReadonlyArray<readonly [name: string, code: string, output: number | null]>,
      inputs: ReadonlyArray<readonly [key: string, code: string, value: string]>
    ]
  >([
    [
      "4",
      [
        ["model", "model", 0],
        ["clip", "clip", 1],
        ["vae", "vae", 2]
      ],
      [["ckpt_name", 'ckpt_name: "v1-5-pruned-emaonly.safetensors"', '"v1-5-pruned-emaonly.safetensors"']]
    ],
    // The rest of a sampler's inputs hold their defaults, so they are not written.
    [
      "3",
      [["kSampler", "kSampler", null]],
      [
        ["model", "model", "model"],
        ["seed", "seed: 156680208700286", "156680208700286"],
        ["positive", "positive", "positive"],
        ["negative", "negative", "negative"],
        ["latent_image", "latent_image: emptyLatentImage", "emptyLatentImage"]
      ]
    ]
  ])("the names and inputs of node %s are", ([nodeId, names, inputs]) =>
    Effect.gen(function* () {
      const [workflow, specs] = yield* sample
      const nodes = spelled(yield* GraphCodegen.generate(workflow, specs))
      const node = Array.findFirst(nodes, (each) => each.nodeId === nodeId)
      assert.deepStrictEqual(
        Option.map(node, (found) => [found.names, found.inputs]),
        Option.some([names, inputs])
      )
    })
  )

  it.effect.each<readonly [key: string, nodeId: string, code: string, value: string]>([
    // A copy is an item of a list, which has no name in the code.
    ["images.image0", "1", "cat", "cat"],
    ["images.image2", "1", "dog", "dog"],
    ["weights.highlights", "2", "highlights: 0.5", "0.5"],
    ["loras.1.strength", "7", "strength: 0.4", "0.4"],
    ["format", "4", 'format: { png: { bit_depth: "16-bit" } }', '{ png: { bit_depth: "16-bit" } }'],
    ["format.bit_depth", "4", 'bit_depth: "16-bit"', '"16-bit"'],
    ["format", "5", 'format: "webp"', '"webp"'],
    ["image", "8", "image: curves", "curves"]
  ])("the dynamic input %s of node %s is", ([key, nodeId, code, value]) =>
    Effect.gen(function* () {
      const nodes = spelled(yield* GraphCodegen.generate(...(yield* dynamic)))
      const inputs = Option.map(
        Array.findFirst(nodes, (node) => node.nodeId === nodeId),
        (node) => Array.filter(node.inputs, ([each]) => each === key)
      )
      assert.deepStrictEqual(inputs, Option.some([[key, code, value]]))
    })
  )

  it.effect("each input that it writes is, once, and where each statement is, without the comment on it", () =>
    Effect.gen(function* () {
      const [workflow, specs] = yield* dynamic
      const generated = yield* GraphCodegen.generate(workflow, specs)
      const nodes = spelled(generated)
      assert.deepStrictEqual(
        Record.fromEntries(Array.map(nodes, ({ inputs, nodeId }) => [nodeId, Array.map(inputs, ([key]) => key)])),
        Record.map(workflow, ({ inputs }) => Record.keys(inputs))
      )
      const [, statements = ""] = String.split(generated.source, "\n\n")
      assert.strictEqual(
        Array.join(
          Array.map(nodes, ({ code }) => code),
          "\n"
        ),
        String.replace(statements, /\/\/ Not checked: .*\n/u, "")
      )
    })
  )

  it.effect.each([80, 60, 48])("the same names and inputs are on lines of %d columns", (width) =>
    Effect.gen(function* () {
      const [workflow, specs] = yield* dynamic
      const wide = yield* GraphCodegen.generate(workflow, specs)
      const narrow = yield* GraphCodegen.generate(workflow, specs, { width })
      assert.notStrictEqual(narrow.source, wide.source)
      assert.deepStrictEqual(squeezed(narrow), squeezed(wide))
    })
  )

  // `const [model99] = Nodes.CheckpointLoaderSimple({` has 48 columns.
  it.effect.each<readonly [width: number, name: string, output: number | null, read: string]>([
    [48, "model", 0, "model"],
    [47, "checkpointLoaderSimple", null, "model: checkpointLoaderSimple.MODEL"]
  ])("a node's name is, on lines of %d columns, when its outputs' have no room there", ([width, name, output, read]) =>
    Effect.gen(function* () {
      const [workflow, specs] = yield* dynamic
      const [loader, stack] = spelled(yield* GraphCodegen.generate(workflow, specs, { width }))
      assert.deepStrictEqual(loader?.names, [[name, name, output]])
      assert.strictEqual(stack?.inputs[0]?.[1], read)
    })
  )
})
