import { assert, describe, it } from "@effect/vitest"
import { Array, Result, String } from "effect"
import { SavedWorkflowCodegen } from "../../src/graph/index.ts"
import { NodeSpec, type Template } from "../../src/workflow/index.ts"

const { Boolean: Flag, Combo, Float, Int, String: Text } = NodeSpec.InputSpec.cases

const text = Text.make({ multiline: true, dynamicPrompts: false })
const steps = Int.make({ control: false, min: 1, max: 100 })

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

const typeOf = (spec: NodeSpec.InputSpec) => String.replace(written(spec), '"Made up.x": ', "")

describe("SavedWorkflowCodegen", () => {
  it("writes the inputs of each workflow, with what they are for and hold now", () => {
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

  it("writes the type of the values each kind of input takes", () => {
    const choice = Combo.make({ options: ["euler", "ddim", 2], control: false })
    const models = Combo.make({ options: ["xl.safetensors", "sd15\\old.ckpt"], control: false })
    assert.strictEqual(typeOf(steps), "number")
    assert.strictEqual(typeOf(Float.make({ control: false })), "number")
    assert.strictEqual(typeOf(text), "string")
    assert.strictEqual(typeOf(Flag.make({})), "boolean")
    assert.strictEqual(typeOf(choice), '"euler" | "ddim" | 2')
    assert.strictEqual(
      typeOf({ ...choice, multiselect: true }),
      '"euler" | "ddim" | 2 | ReadonlyArray<"euler" | "ddim" | 2>'
    )
    assert.strictEqual(typeOf(models), '"xl.safetensors" | "sd15\\\\old.ckpt" | (string & {})')
    assert.strictEqual(typeOf({ ...models, options: [] }), "(string & {})")
    // Its class takes a choice that is not in its list, such as a second GPU.
    assert.strictEqual(typeOf({ ...choice, unlisted: "any" }), '"euler" | "ddim" | 2 | (string & {})')
    // An input that takes uploads lists the user's own files, which are left out.
    assert.strictEqual(typeOf({ ...models, options: ["me.png"], upload: "image" }), "string")
  })

  it("writes a long list once, and then as the type of the input it was written for", () => {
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

  it("writes an input without a name of its own under its address", () => {
    assert.strictEqual(written(steps, { names: [] }), '"1.x": number')
  })

  it("writes each name once, and none that two inputs share, which RunTemplate refuses", () => {
    assert.strictEqual(written(steps, { names: ["Made up.x", "Made up.x"] }), '"Made up.x": number')
    const source = SavedWorkflowCodegen.generate([
      described("a.json", [
        parameter("c", steps, { names: ["a.b.c"] }),
        parameter("b.c", text, { names: ["a.b.c", "prompt"] })
      ])
    ])
    assert.include(source, '"a.json": {\n      "1.c": number\n      prompt: string\n    }')
  })

  it("writes the address too of a node whose id is no number, which SavedWorkflow.Addresses does not take", () => {
    assert.strictEqual(
      written(steps, { address: "loader.x", nodeId: "loader" }),
      '"Made up.x": number\n"loader.x": number'
    )
    assert.strictEqual(written(steps, { address: "12:5.x", nodeId: "12:5" }), '"Made up.x": number')
  })

  it("says what a number, a switch or a choice is saved as, but repeats no prompt and no picture's name", () => {
    const sampler = Combo.make({ options: ["euler", "ddim"], control: false })
    const picture = Combo.make({ options: ["me.png"], control: false, upload: "image" })
    assert.include(written(steps, { value: 20 }), "/** Saved as 20 */")
    assert.include(written(Flag.make({}), { value: false }), "/** Saved as false */")
    assert.include(written(sampler, { value: "ddim" }), '/** Saved as "ddim" */')
    assert.strictEqual(written(text, { value: "a red fox" }), '"Made up.x": string')
    assert.strictEqual(written(picture, { value: "me.png" }), '"Made up.x": string')
  })

  it("lets no name or text out of its place", () => {
    const hostile = '*/ "} \u{200B}'
    assert.strictEqual(
      written(text, { names: [hostile], description: hostile }),
      '/** *\\/ "} \\u200B */\n"*/ \\"} \\u200B": string'
    )
  })
})
