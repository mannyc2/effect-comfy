/** The inputs of the workflows saved in a server, as types. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Result, String } from "effect"
import { SavedWorkflowCodegen } from "../../src/graph/index.ts"
import { NodeSpec, type Template } from "../../src/workflow/index.ts"

const { Boolean: Flag, Combo, Float, Int, Link, String: Text } = NodeSpec.InputSpec.cases

const text = Text.make({ multiline: true, dynamicPrompts: false })
const steps = Int.make({ control: false, min: 1, max: 100 })
const choice = Combo.make({ options: ["euler", "ddim", 2], control: false })
const models = Combo.make({ options: ["xl.safetensors", "sd15\\old.ckpt"], control: false })
const picture = Combo.make({ options: ["me.png"], control: false, upload: "image" })
const boxes = Link.make({ types: ["ARRAY"] })

// An input of a made-up node 1, named `Made up.<input>` unless `rest` says otherwise.
const parameter = (
  input: string,
  spec: NodeSpec.InputSpec,
  rest: Partial<Template.Parameter> = {}
): Template.Parameter => ({
  address: `1.${input}`,
  nodeId: "1",
  input,
  classType: "MadeUp",
  names: [`Made up.${input}`],
  required: true,
  spec,
  ...rest
})

const described = (path: string, parameters: ReadonlyArray<Template.Parameter>) => ({
  path,
  description: Result.succeed({ parameters, outputs: [] })
})

// What is written inside the interface for one input.
const written = (spec: NodeSpec.InputSpec, rest?: Partial<Template.Parameter>) => {
  const source = SavedWorkflowCodegen.generate([described("a.json", [parameter("x", spec, rest)])])
  const lines = String.split(source, "\n")
  return Array.join(
    Array.map(
      Array.takeWhile(Array.drop(lines, lines.indexOf('    "a.json": {') + 1), (line) => line !== "    }"),
      (line) => String.slice(line, 6)
    ),
    "\n"
  )
}

describe("A module of saved workflows", () => {
  it("has the inputs of each, with what they are for and hold now", () => {
    assert.strictEqual(
      SavedWorkflowCodegen.generate([
        described("portraits/fox.json", [
          parameter("text", text, {
            names: ["Positive.text", "prompt"],
            description: "What to paint",
            value: "a red fox"
          }),
          parameter("steps", steps, { value: 20 })
        ]),
        described("empty.json", []),
        { path: "broken.json", description: Result.fail("Node 4 is a MadeUpLoader, which\nthe server does not have.") }
      ]),
      `/** The workflows saved in a ComfyUI server, with the inputs of each. */

import type {} from "effect-comfy"

declare module "effect-comfy" {
  interface SavedWorkflowInputs {
    "portraits/fox.json": {
      /** What to paint */
      "Positive.text": string
      /** What to paint */
      prompt: string
      /** Saved as 20 */
      "Made up.steps": number
    }
    "empty.json": {}
    /**
     * Its inputs are not known, so it takes any:
     * Node 4 is a MadeUpLoader, which
     * the server does not have.
     */
    "broken.json": Record<string, unknown>
  }
}
`
    )
  })

  it.each<readonly [what: string, spec: NodeSpec.InputSpec, type: string]>([
    ["a whole number", steps, "number"],
    ["a number", Float.make({ control: false }), "number"],
    ["a text", text, "string"],
    ["a switch", Flag.make({}), "boolean"],
    ["a choice", choice, '"euler" | "ddim" | 2'],
    [
      "a choice of several",
      { ...choice, multiselect: true },
      '"euler" | "ddim" | 2 | ReadonlyArray<"euler" | "ddim" | 2>'
    ],
    ["a file, which can be any other", models, '"xl.safetensors" | "sd15\\\\old.ckpt" | (string & {})'],
    ["a file, where the server has none", { ...models, options: [] }, "(string & {})"],
    // Such as a second GPU.
    [
      "a choice whose class takes one not in its list",
      { ...choice, unlisted: "any" },
      '"euler" | "ddim" | 2 | (string & {})'
    ],
    ["an upload, without the names of the user's own files", picture, "string"],
    ["a list in a link's place, such as the boxes of a layout", boxes, "ReadonlyArray<unknown>"]
  ])("has the type of %s", (_what, spec, type) => {
    assert.strictEqual(written(spec), `"Made up.x": ${type}`)
  })

  it("has a long list once, and then the type of the input that it was written for", () => {
    const loras = Combo.make({
      options: Array.makeBy(20, (index) => `made-up-${index}.safetensors`),
      control: false
    })
    const source = SavedWorkflowCodegen.generate([
      described("a.json", [parameter("x", loras, { names: ["Made up.x", "lora"] }), parameter("y", steps)]),
      described("b.json", [parameter("x", loras), parameter("y", steps)])
    ])
    assert.lengthOf(String.split(source, "made-up-19.safetensors"), 2)
    assert.include(source, 'lora: SavedWorkflowInputs["a.json"]["Made up.x"]\n      "Made up.y": number')
    assert.include(
      source,
      '"b.json": {\n      "Made up.x": SavedWorkflowInputs["a.json"]["Made up.x"]\n      "Made up.y": number'
    )
  })

  it.each<readonly [what: string, of: Partial<Template.Parameter>, written: string]>([
    ["its names", { names: ["Made up.x", "x"] }, '"Made up.x": number\nx: number'],
    ["its address, when it has no name", { names: [] }, '"1.x": number'],
    // `SavedWorkflow.Addresses` takes those of nodes with a number.
    [
      "its address as well, when its node's id is no number",
      { address: "loader.x", nodeId: "loader" },
      '"Made up.x": number\n"loader.x": number'
    ],
    ["its names alone, in a subgraph", { address: "12:5.x", nodeId: "12:5" }, '"Made up.x": number'],
    // Neither the comment nor the name can end before its end.
    [
      "a hostile name, escaped",
      { names: ['*/ "} \u{200B}'], description: '*/ "} \u{200B}' },
      '/** *\\/ "} \\u200B */\n"*/ \\"} \\u200B": number'
    ]
  ])("has an input under %s", (_what, rest, expected) => {
    assert.strictEqual(written(steps, rest), expected)
  })

  it.each<readonly [what: string, spec: NodeSpec.InputSpec, value: unknown, comment: string]>([
    ["what a number is", steps, 20, "/** Saved as 20 */\n"],
    ["what a switch is", Flag.make({}), false, "/** Saved as false */\n"],
    ["what a choice is", choice, "ddim", '/** Saved as "ddim" */\n'],
    ["no prompt", text, "a red fox", ""],
    ["no picture's name", picture, "me.png", ""],
    ["no list, whose items can hold a prompt", boxes, { __value__: [{ type: "text", text: "a red fox" }] }, ""]
  ])("says %s saved as", (_what, spec, value, comment) => {
    assert.strictEqual(String.slice(written(spec, { value }), 0, comment.length), comment)
    assert.strictEqual(String.includes(written(spec, { value }), "Saved as"), comment !== "")
  })
})
