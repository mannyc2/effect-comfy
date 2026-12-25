import { assert, describe, it } from "@effect/vitest"

import { linesOfCode } from "../../scripts/guides/meant.ts"

const lines = [
  'import { ComfyClient, Run } from "effect-comfy"',
  "const comfy = yield* ComfyClient.ComfyClient",
  'const run = comfy("Run", { workflow })',
  "const Runner = run",
  'yield* comfy("Run", { workflow, promptId })',
  "$run.workflow_"
]

describe("the lines that a piece of code in the words is about", () => {
  it("are the new ones that have it", () => {
    assert.deepStrictEqual(linesOfCode(lines, [3, 4], "Run"), [4])
    assert.deepStrictEqual(linesOfCode(lines, [2, 4], "workflow"), [2, 4])
  })

  it("are its first place when it isn't new, and an import only when it is nowhere else", () => {
    assert.deepStrictEqual(linesOfCode(lines, [3], "ComfyClient"), [1])
    assert.deepStrictEqual(linesOfCode(lines, [], "Run"), [2])
    assert.deepStrictEqual(linesOfCode(lines.slice(0, 2), [], "Run"), [0])
  })

  it("don't have it as a part of another name", () => {
    assert.deepStrictEqual(linesOfCode(lines, [5], "run"), [2])
    assert.deepStrictEqual(linesOfCode(lines, [], "Client"), [])
    // The first place in a line may be such a part, and the next one not.
    assert.deepStrictEqual(linesOfCode(["runner(run)"], [0], "run"), [0])
  })

  it("can be about more than a name", () => {
    assert.deepStrictEqual(linesOfCode(lines, [], "{ workflow }"), [2])
    assert.deepStrictEqual(linesOfCode(lines, [], "nowhere"), [])
  })
})
