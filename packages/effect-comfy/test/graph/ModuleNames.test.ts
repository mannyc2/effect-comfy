/** The names that `comfy codegen` exports the classes of a server under, whatever those are called. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Record, String } from "effect"
import { NodeCodegen } from "../../src/graph/index.ts"
import { classOf } from "../classes.ts"
import { generatedClasses } from "./written.ts"

const named = (classTypes: ReadonlyArray<string>) =>
  Effect.all(Record.fromEntries(Array.map(classTypes, (classType) => [classType, classOf(classType, {})])))

describe("A class is exported", () => {
  it.effect.each<
    readonly [what: string, classTypes: ReadonlyArray<string>, exported: Readonly<Record<string, string>>]
  >([
    ["under its own name", ["KSampler", "$weird_1"], { KSampler: "KSampler", $weird_1: "$weird_1" }],
    [
      "under a name made of its own when that is no identifier, and under its own too",
      ["Image Save|pysssss"],
      { Image_Save_pysssss: "Image Save|pysssss", "Image Save|pysssss": "Image Save|pysssss" }
    ],
    [
      "under a numbered one when another class has the name made for it",
      ["Image Save|pysssss", "Image_Save_pysssss"],
      {
        Image_Save_pysssss: "Image_Save_pysssss",
        Image_Save_pysssss1: "Image Save|pysssss",
        "Image Save|pysssss": "Image Save|pysssss"
      }
    ],
    [
      "never under a made-up name that is another class's",
      ["delete", "delete1", "a b", "a_b", "a_b1"],
      {
        a_b: "a_b",
        a_b1: "a_b1",
        a_b2: "a b",
        "a b": "a b",
        delete1: "delete1",
        delete2: "delete",
        delete: "delete"
      }
    ],
    [
      "under a name without the invisible characters of its own",
      // A joiner, and a Hangul filler, which JavaScript takes for a letter.
      ["Load\u200DImage", "Save\u3164Image"],
      {
        Load_Image: "Load\u200DImage",
        "Load\u200DImage": "Load\u200DImage",
        Save_Image: "Save\u3164Image",
        "Save\u3164Image": "Save\u3164Image"
      }
    ],
    // `generatedFrom` is what the module says of itself.
    [
      "under a made-up name alone when the module has another use for its own",
      ["generatedFrom", "generatedFrom1"],
      { generatedFrom1: "generatedFrom1", generatedFrom2: "generatedFrom" }
    ],
    // `export { x as "\ud800" }` is a syntax error, so the whole module would not load.
    ["under a made-up name alone when no export can have its own", ["Load\ud800"], { Load_: "Load\ud800" }],
    ["under its own though the module imports that name", ["Graph", "Note"], { Graph: "Graph", Note: "Note" }]
  ])("%s", ([, classTypes, exported]) =>
    Effect.gen(function* () {
      const classes = yield* generatedClasses(yield* named(classTypes))
      assert.deepStrictEqual(
        Record.map(classes, ({ classType }) => classType),
        exported
      )
    })
  )

  it.effect("with a list of the ones that have two names, when there are any", () =>
    Effect.gen(function* () {
      const list = "// The classes exported above under another name, under their real names.\nexport {"
      const plain = NodeCodegen.generate(yield* named(["KSampler"])).source
      const renamed = NodeCodegen.generate(yield* named(["KSampler", "delete", "a b"])).source
      assert.isFalse(String.includes(plain, list))
      assert.isTrue(String.includes(renamed, `${list}\n  a_b as "a b",\n  delete1 as "delete"\n}\n`))
    })
  )

  it.effect("the same whether another class takes the import's name or not", () =>
    Effect.gen(function* () {
      const alone = NodeCodegen.generate(yield* named(["Note"]))
      const beside = NodeCodegen.generate(yield* named(["Graph", "Note"]))
      assert.include(beside.source, 'import { Graph as Graph1 } from "effect-comfy/graph"')
      assert.include(beside.source, 'export const Note = Graph1.node("Note"')
      assert.strictEqual(beside.hashes["Note"], alone.hashes["Note"])
    })
  )
})
