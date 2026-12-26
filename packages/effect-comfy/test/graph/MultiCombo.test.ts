/**
 * A choice input that takes several of its choices (ComfyUI's MultiCombo), from
 * the class generated for it to the prompt: its node takes a list and nothing
 * else, since ComfyUI passes a lone choice on as a text.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Record, Schema } from "effect"
import { Graph, GraphCodegen, NodeCodegen } from "../../src/graph/index.ts"
import { NodeSpec } from "../../src/workflow/index.ts"

const Tagger = Graph.node("Tagger", {
  inputs: {
    tags: Graph.combo(["cat", "dog", "fox"], { multiselect: true }),
    images: Graph.file({ multiselect: true })
  },
  outputs: [["STRING", "STRING"]]
})

// The same class as a server describes it.
const specs = {
  Tagger: NodeSpec.fromDefinition("Tagger", {
    name: "Tagger",
    input: {
      required: {
        tags: ["COMBO", { options: ["cat", "dog", "fox"], default: ["dog"], multiselect: true }],
        images: ["COMBO", { options: ["a.png"], multiselect: true }]
      }
    },
    output: ["STRING"]
  })
}

const tagged = (inputs: Readonly<Record<string, unknown>>) => ({ "1": { class_type: "Tagger", inputs } })

const check = (inputs: Readonly<Record<string, unknown>>) =>
  Array.map(Graph.validate(tagged(inputs), { Tagger }), ({ _tag: tag }) => tag)

const sent = { tags: { __value__: ["cat", "fox"] }, images: { __value__: ["b.png"] } }

describe("A choice input that takes several choices", () => {
  it("is generated as one that takes a list, with no choice to start at", () => {
    const { source } = NodeCodegen.generate(specs)
    assert.include(source, `tags: Graph.combo(["cat", "dog", "fox"], { multiselect: true })`)
    assert.include(source, "images: Graph.file({ multiselect: true })")
  })

  it("takes a list, which a prompt holds wrapped", () => {
    const workflow = Graph.build((graph) => {
      graph.add(Tagger, { tags: ["cat", "fox"], images: ["b.png"] })
    })
    assert.deepStrictEqual(
      Array.map(Record.values(workflow), ({ inputs }) => inputs),
      [sent]
    )
  })

  it("does not compile with one choice, one it does not have, or none", () => {
    // @ts-expect-error a list has no default
    Graph.combo(["cat", "dog"], { multiselect: true, default: "cat" })
    const workflow = Graph.build((graph) => {
      // @ts-expect-error one choice is no list
      graph.add(Tagger, { tags: "cat", images: ["b.png"] })
      // @ts-expect-error it has no wolf
      graph.add(Tagger, { tags: ["wolf"], images: ["b.png"] })
      // @ts-expect-error one file is no list
      graph.add(Tagger, { tags: ["cat"], images: "b.png" })
      // @ts-expect-error nothing is sent in its place
      graph.add(Tagger, { images: ["b.png"] })
    })
    assert.isFalse(Record.has(workflow["4"]?.inputs ?? {}, "tags"))
  })

  it.each<readonly [value: unknown, takes: boolean]>([
    [["cat", "fox"], true],
    [[], true],
    [["wolf"], false],
    ["cat", false]
  ])("has a schema for %j: %s", (value, takes) => {
    assert.strictEqual(Schema.is(Graph.toSchema(Tagger.inputs.tags))(value), takes)
  })

  it("is checked choice by choice", () => {
    assert.deepStrictEqual(check(sent), [])
    assert.deepStrictEqual(check({ ...sent, tags: { __value__: ["cat", "wolf", "bear"] } }), [
      "UnknownChoice",
      "UnknownChoice"
    ])
  })

  it.effect.each<readonly [what: string, inputs: Readonly<Record<string, unknown>>, code: string, unchecked: number]>([
    ["a list as the list", sent, `Nodes.Tagger({ tags: ["cat", "fox"], images: ["b.png"] })`, 0],
    // As someone may have written it: it stays what it was.
    ["a lone choice unchecked", { ...sent, tags: "cat" }, `Graph.unchecked("Tagger", { tags: "cat"`, 1],
    ["what is no choice unchecked", { ...sent, tags: { __value__: ["wolf"] } }, `Graph.unchecked("Tagger", {`, 1]
  ])("is written from a workflow with %s", ([, inputs, code, unchecked]) =>
    Effect.gen(function* () {
      const generated = yield* GraphCodegen.generate(tagged(inputs), specs)
      assert.include(generated.source, code)
      assert.lengthOf(generated.unchecked, unchecked)
    })
  )
})
