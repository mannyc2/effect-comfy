/**
 * Text of a server's in the module `comfy codegen` writes: descriptions,
 * tooltips, choices and names, none of which may end a comment or a string
 * early, or stand in the file unseen.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, Record } from "effect"
import { NodeCodegen } from "../../src/graph/index.ts"
import { classOf } from "../classes.ts"
import { classWritten, declarationIn, inputsWritten } from "./written.ts"

describe("A description", () => {
  it.effect.each<readonly [what: string, description: string, comment: string]>([
    ["one line", "Loads a picture.", "/** Loads a picture. */"],
    ["several, a line each", "Loads a picture.\nAnd its mask.", "/**\n * Loads a picture.\n * And its mask.\n */"],
    ["what would end the comment, escaped", "Ends here */ or not", "/** Ends here *\\/ or not */"],
    ["a line separator as the end of a line", "One\u{2028}Two\rThree", "/**\n * One\n * Two\n * Three\n */"],
    ["another space as a plain one", "Two\u{A0}words\u{3000}end", "/** Two words end */"],
    ["half a character as the one for what is unknown", "Steps\ud800", "/** Steps\ufffd */"],
    ["an invisible character as the text of its escape", "Right\u{202E}to left", "/** Right\\u202Eto left */"],
    // Two UTF-16 units, as JSON writes it.
    ["a tag character as the text of its two", "Flag \u{1F3F4}\u{E0067}", "/** Flag \u{1F3F4}\\uDB40\\uDC67 */"]
  ])("is a comment above its class, with %s", ([, description, comment]) =>
    Effect.gen(function* () {
      const generated = NodeCodegen.generate({ Doc: yield* classOf("Doc", {}, { description }) })
      assert.include(generated.source, `\n\n${comment}\nexport const Doc = `)
    })
  )

  it.effect("of an input is a comment above that", () =>
    Effect.gen(function* () {
      const spec = yield* classOf("Doc", { steps: ["INT", { default: 20, tooltip: "How many\nsteps" }] })
      assert.include(
        classWritten(spec),
        "\n    /**\n     * How many\n     * steps\n     */\n    steps: Graph.int({ default: 20 })\n"
      )
    })
  )
})

describe("A name or a choice", () => {
  it.effect("is written with an escape for each invisible character", () =>
    Effect.gen(function* () {
      // Raw, none would show in the file, and the repository's own lint rule would report each.
      const spec = yield* classOf(
        "Join\u{200D}er",
        { "\u{3164}": [["fast\u{FE0F}", "slow"], {}] },
        { display_name: "Join\u{200B}er", output: ["IMAGE"], output_name: ["OUT\u{200C}"] }
      )
      const { hashes, source } = NodeCodegen.generate({ [spec.classType]: spec })
      assert.notMatch(source, /\p{Default_Ignorable_Code_Point}/u)
      assert.strictEqual(
        declarationIn(source, "Join\\u200Der"),
        `export const Join_er = Graph.node("Join\\u200Der", {
  title: "Join\\u200Ber",
  inputs: {
    "\\u3164": Graph.combo(["fast\\uFE0F", "slow"], { default: "fast\\uFE0F" })
  },
  outputs: [["OUT\\u200C", "IMAGE"]]
})`
      )
      assert.include(source, 'Join_er as "Join\\u200Der"')
      assert.deepStrictEqual(NodeCodegen.recordedHashes(source), Option.some(hashes))
    })
  )

  it.effect("may hold quotes, backslashes and line breaks", () =>
    Effect.gen(function* () {
      const spec = yield* classOf("Pick", { "a key": [['say "hi"', "back\\slash", "line\nbreak"], {}] })
      assert.deepStrictEqual(inputsWritten(spec), {
        '"a key"': 'Graph.combo(["say \\"hi\\"", "back\\\\slash", "line\\nbreak"], { default: "say \\"hi\\"" })'
      })
    })
  )

  it.effect("may be __proto__, which is written as a key and not as the prototype", () =>
    Effect.gen(function* () {
      const inputs = Record.fromEntries([["__proto__", ["INT", {}]]])
      const specs = Record.fromEntries([["__proto__", yield* classOf("__proto__", inputs)]])
      const { hashes, source } = NodeCodegen.generate(specs)
      assert.include(source, '["__proto__"]: Graph.int()')
      assert.deepStrictEqual(Array.fromIterable(Record.keys(hashes)), ["__proto__"])
      assert.deepStrictEqual(NodeCodegen.recordedHashes(source), Option.some(hashes))
    })
  )
})
