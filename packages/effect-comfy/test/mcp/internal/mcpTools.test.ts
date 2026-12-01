import { assert, describe, it } from "@effect/vitest"
import { Array, String } from "effect"
import { toolName, toolNameProblems } from "../../../src/mcp/internal/mcpTools.ts"

// Each name with the problem to report when it is empty.
const named = (...names: ReadonlyArray<string>) =>
  Array.map(names, (name, index) => ({ name, ifEmpty: `name ${index} is empty` }))

describe("mcpTools", () => {
  it("replaces what a tool name may not hold with _", () => {
    assert.strictEqual(toolName("models.list"), "models_list")
    assert.strictEqual(toolName("Run-Template_2"), "Run-Template_2")
    // An emoji is two UTF-16 code units but one character, so one `_`.
    assert.strictEqual(toolName("a😀"), "a_")
    assert.strictEqual(toolName("café"), "caf_")
  })

  it("reports an empty tool name, which MCP refuses, once and as its own problem", () => {
    assert.deepStrictEqual(toolNameProblems(named("")), ["name 0 is empty"])
    assert.deepStrictEqual(toolNameProblems(named("models.list", "")), ["name 1 is empty"])
    // Two empty names are two problems, not also a clash.
    assert.deepStrictEqual(toolNameProblems(named("", "")), ["name 0 is empty", "name 1 is empty"])
  })

  it("reports a name too long and two names that become one tool", () => {
    const long = String.repeat(65)("a")
    assert.deepStrictEqual(toolNameProblems(named(long)), [`tool name "${long}" is longer than 64 characters`])
    assert.deepStrictEqual(toolNameProblems(named(String.repeat(64)("a"))), [])
    assert.deepStrictEqual(toolNameProblems(named("a.b", "a_b")), ['"a.b" and "a_b" would both be the tool a_b'])
  })
})
