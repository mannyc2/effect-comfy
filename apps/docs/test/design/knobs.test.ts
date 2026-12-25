import { assert, describe, it } from "@effect/vitest"
import { Array, String } from "effect"
import { code, written } from "../../src/design/demo.ts"
import { amount, oneOf, read, to, words } from "../../src/design/knobs.ts"

const look = oneOf("look", ["solid", "quiet"])
const label = words("label", "Run it")
const steps = amount("steps", 20)

describe("the values that can be changed in a demo's code", () => {
  it("are what they begin with until one is set, and stay that if it is no value for them", () => {
    assert.strictEqual(read({}, look), "solid")
    assert.strictEqual(read(to(look, "quiet"), look), "quiet")
    assert.strictEqual(read({ look: "loud" }, look), "solid")
    assert.strictEqual(read({ steps: "8" }, steps), 20)
  })

  it("are written as code, each where the page finds it", () => {
    const { marks, source } = written(code`Button(h, { look: ${look}, steps: ${steps} }, ${label})`, {
      ...to(label, 'Say "hi"'),
      ...to(steps, 8)
    })
    assert.strictEqual(source, 'Button(h, { look: "solid", steps: 8 }, "Say \\"hi\\"")')
    assert.deepStrictEqual(
      Array.flatMap(marks, ({ end, start, token }) =>
        token.input === "" ? [] : [[token.input, String.slice(source, start, end)]]
      ),
      [
        ["look", '"solid"'],
        ["steps", "8"],
        ["label", '"Say \\"hi\\""']
      ]
    )
  })
})
