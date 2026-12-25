import { assert, describe, it } from "@effect/vitest"
import { Array, Option, String } from "effect"

import { linesOn, linksIn, nodeOn } from "../../src/program/links.ts"

const node = (type: string, title: string) => ({ class_type: type, inputs: {}, _meta: { title } })
const workflow = {
  "4": node("CheckpointLoaderSimple", "Load Checkpoint"),
  "6": node("CLIPTextEncode", "Positive Prompt"),
  "7": node("CLIPTextEncode", "Negative Prompt"),
  "3": node("KSampler", "KSampler")
}

const source = `const { clip, model } = Nodes.CheckpointLoaderSimple({ ckpt_name: "a (b.safetensors" })
const sampled = Nodes.KSampler({
  model,
  positive: Nodes.CLIPTextEncode({
    text: "a fox)",
    clip
  }).conditioning,
  negative: Nodes.CLIPTextEncode({ text: "", clip }).conditioning
})
const other = ApiWorkflow.patch(workflow, { "Positive Prompt.text": "a boat" })
const [sampler] = ApiWorkflow.nodesOf(workflow, Nodes.KSampler)`

/** The lines of a node, counted by what is in them. */
const textOn = (id: string) => {
  const lines = String.split(source, "\n")
  return Array.map(linesOn(linksIn(source, workflow), id), (line) => String.trim(lines[line] ?? ""))
}

describe("the lines that make a node", () => {
  it("go to the end of its call, whatever brackets its strings have", () => {
    assert.deepStrictEqual(textOn("4"), [
      'const { clip, model } = Nodes.CheckpointLoaderSimple({ ckpt_name: "a (b.safetensors" })'
    ])
  })

  it("aren't those of a node that is made inside of it", () => {
    assert.deepStrictEqual(textOn("3"), [
      "const sampled = Nodes.KSampler({",
      "model,",
      "})",
      "const [sampler] = ApiWorkflow.nodesOf(workflow, Nodes.KSampler)"
    ])
  })

  it("are told apart by their order when two nodes have one class", () => {
    assert.deepStrictEqual(textOn("6"), [
      "positive: Nodes.CLIPTextEncode({",
      'text: "a fox)",',
      "clip",
      "}).conditioning,",
      'const other = ApiWorkflow.patch(workflow, { "Positive Prompt.text": "a boat" })'
    ])
    assert.deepStrictEqual(textOn("7"), ['negative: Nodes.CLIPTextEncode({ text: "", clip }).conditioning'])
  })

  it("lead to the innermost node, or to none", () => {
    const links = linksIn(source, workflow)
    assert.deepStrictEqual(
      Array.map([0, 1, 4, 7, 9, 10], (line) => nodeOn(links, line)),
      [Option.some("4"), Option.some("3"), Option.some("6"), Option.some("7"), Option.some("6"), Option.some("3")]
    )
    assert.isTrue(Option.isNone(nodeOn(linksIn("const a = 1", workflow), 0)))
  })
})
