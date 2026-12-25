import { assert, describe, it } from "@effect/vitest"
import { Array, Option, String } from "effect"

import { problemTold, told } from "../../scripts/types.ts"

const said = (type: string) => Option.getOrElse(told(type), () => "nothing")
const texts = (count: number) =>
  Array.join(
    Array.makeBy(count, (index) => `"model_${index}"`),
    " | "
  )

describe("what the site says of a name", () => {
  it("is without what the name shows already", () => {
    assert.strictEqual(said('(alias) module "./nodes.ts"'), 'module "./nodes.ts"')
    assert.strictEqual(said("(property) title?: string | undefined"), "title?: string")
    assert.strictEqual(said('(property) path: string & Brand<"WorkflowPath">'), "path: WorkflowPath")
    assert.strictEqual(
      said('function Redacted(name?: string): Config.Config<import("effect/Redacted").Redacted<string>>'),
      "function Redacted(name?: string): Config.Config<Redacted<string>>"
    )
  })

  it("leaves out what a call was made with, which is in the code beside it", () => {
    assert.strictEqual(
      said("(method) ObjectConstructor.entries<{ readonly a: string }>(o: string[]): string[]"),
      "ObjectConstructor.entries(o: string[]): string[]"
    )
  })

  it("is nothing for a pipe, which has the types of all that is in it", () => {
    assert.strictEqual(
      said("(method) Pipeable.pipe<Effect<void, never, never>, void>(ab: () => void): void"),
      "nothing"
    )
  })

  it("is on more lines if it is long, and without the inside of objects if it is longer still", () => {
    const deep = (depth: number): string => (depth === 0 ? "string" : `{ inside: ${deep(depth - 1)}; beside: number }`)
    const type = `const all: Map<${deep(9)}, ${deep(9)}>`
    const lines = String.split(said(type), "\n")
    assert.isTrue(lines.length > 1 && lines.length <= 12)
    assert.isTrue(Array.every(lines, (line) => line.length <= 72))
    assert.include(said(type), "{ … }")
  })

  it("names the first of many texts, and counts the others", () => {
    assert.strictEqual(
      problemTold(`Type "a" is not assignable to type ${texts(12)}.`),
      `Type "a" is not assignable to type ${texts(5)} | … 7 more.`
    )
    assert.strictEqual(problemTold(`Type ${texts(12)} | … 30 more.`), `Type ${texts(5)} | … 37 more.`)
    assert.strictEqual(problemTold(`Type ${texts(6)}.`), `Type ${texts(6)}.`)
  })
})
