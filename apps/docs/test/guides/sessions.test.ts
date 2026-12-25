import { assert, describe, it } from "@effect/vitest"

import { askedIn, outOfBlock } from "../../scripts/guides/sessions.ts"

describe("the commands of a guide", () => {
  it("say by their mark what to do with them, and by their end whether they go on", () => {
    assert.deepStrictEqual(
      askedIn("$ comfy models\n$$ mkdir src\n$? bun add effect-comfy\n$< nodes.ts 1,3\n$ comfy tail &"),
      [
        { mark: "$", text: "comfy models", isBeside: false },
        { mark: "$$", text: "mkdir src", isBeside: false },
        { mark: "$?", text: "bun add effect-comfy", isBeside: false },
        { mark: "$<", text: "nodes.ts 1,3", isBeside: false },
        { mark: "$", text: "comfy tail", isBeside: true }
      ]
    )
  })

  it("are only the lines with a mark", () => {
    assert.deepStrictEqual(askedIn("comfy models\n\n# $ no\n$no"), [])
  })
})

describe("lines cut out of a file", () => {
  it("lose the space that all of them begin with", () => {
    assert.strictEqual(outOfBlock("    a: {\n\n      b\n    }"), "a: {\n\n  b\n}")
    assert.strictEqual(outOfBlock("a\n  b"), "a\n  b")
  })
})
