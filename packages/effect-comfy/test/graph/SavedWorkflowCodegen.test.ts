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
      /**
       * What to paint
       * Saved as "a red fox"
       */
      "Positive.text": string
      /**
       * What to paint
       * Saved as "a red fox"
       */
      prompt: string
      /** Saved as 20 */
      "Made up.steps": number
    }
    "empty.json": {}
    /**
     * ComfyUI cannot run it as it is, so its inputs are not known:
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
    // An input that takes uploads lists the user's own files, which are left out.
    assert.strictEqual(typeOf({ ...models, options: ["me.png"], upload: "image" }), "string")
  })

  it("writes an input without a name of its own under its address", () => {
    assert.strictEqual(written(steps, { names: [] }), '"1.x": number')
  })

  it("cuts a long value short, and leaves out one it cannot show", () => {
    const long = written(text, { value: String.repeat("fox ", 100) })
    assert.include(long, `Saved as "${String.repeat("fox ", 50)}"...`)
    assert.strictEqual(written(text, { value: { nested: true } }), '"Made up.x": string')
  })

  it("lets no name or text out of its place", () => {
    const hostile = '*/ "} \u{200B}'
    assert.strictEqual(
      written(text, { names: [hostile], description: hostile }),
      '/** *\\/ "} \\u200B */\n"*/ \\"} \\u200B": string'
    )
  })
})
