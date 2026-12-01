import { assert, describe, it } from "@effect/vitest"
import { String } from "effect"
import { toolName, toolNameProblems } from "../../../src/mcp/internal/mcpTools.ts"

describe("mcpTools", () => {
  it("replaces what a tool name may not hold with _", () => {
    assert.strictEqual(toolName("models.list"), "models_list")
    assert.strictEqual(toolName("Run-Template_2"), "Run-Template_2")
  })

  it("reports an empty tool name, which MCP refuses", () => {
    assert.deepStrictEqual(toolNameProblems([""]), ["a tool name is empty"])
    assert.deepStrictEqual(toolNameProblems(["models.list", ""]), ["a tool name is empty"])
  })

  it("reports a name too long and two names that become one tool", () => {
    const long = String.repeat(65)("a")
    assert.deepStrictEqual(toolNameProblems([long]), [`tool name "${long}" is longer than 64 characters`])
    assert.deepStrictEqual(toolNameProblems([String.repeat(64)("a")]), [])
    assert.deepStrictEqual(toolNameProblems(["a.b", "a_b"]), ['"a.b" and "a_b" would both be the tool a_b'])
  })
})
