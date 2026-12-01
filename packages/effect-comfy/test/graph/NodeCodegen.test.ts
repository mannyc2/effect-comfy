import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, Record, Schema, String } from "effect"
import { NodeCodegen } from "../../src/graph/index.ts"
import { NodeSpec } from "../../src/workflow/index.ts"
import { generatedFrom } from "../fixtures/nodes.ts"
import { objectInfo } from "../../src/testing/Samples.ts"

// The fixture is known to decode; a failure there is a broken test, not a result.
const specs = Schema.decodeUnknownEffect(Schema.Record(Schema.String, NodeSpec.NodeDefinition))(objectInfo).pipe(
  Effect.map(NodeSpec.fromObjectInfo),
  Effect.orDie
)

const spec = (classType: string, fields: Partial<NodeSpec.NodeSpec> = {}): NodeSpec.NodeSpec => ({
  classType,
  displayName: classType,
  module: "nodes",
  outputNode: false,
  inputs: [],
  hidden: [],
  outputs: [],
  ...fields
})

// The generated declaration of one class: the module puts a blank line between them.
const declarationOf = (source: string, classType: string) =>
  Option.getOrElse(
    Array.findFirst(String.split(source, "\n\n"), (declaration) =>
      String.includes(`Graph.node("${classType}"`)(declaration)
    ),
    () => ""
  )

describe("NodeCodegen", () => {
  it.effect("wrote fixtures/nodes.ts, which the Graph tests use, from fixtures/objectInfo.ts", () =>
    Effect.gen(function* () {
      // If this fails after a change to the generator, write the module again
      // with NodeCodegen.generate(specs, { importFrom: "../../src/graph/index.ts", comfyui: "0.46.0" }).
      const generated = NodeCodegen.generate(yield* specs, {
        importFrom: "../../src/graph/index.ts",
        comfyui: "0.46.0"
      })
      assert.deepStrictEqual(generatedFrom.hashes, generated.hashes)
      assert.strictEqual(generatedFrom.comfyui, "0.46.0")
    })
  )

  it.effect("writes links, values, fixed choices, server files and optional inputs", () =>
    Effect.gen(function* () {
      const { source } = NodeCodegen.generate(yield* specs)
      assert.include(source, 'import { Graph } from "effect-comfy/graph"')
      assert.strictEqual(
        declarationOf(source, "ImageScaleBy"),
        `export const ImageScaleBy = Graph.node("ImageScaleBy", {
  title: "Upscale Image By",
  inputs: {
    image: Graph.link("IMAGE"),
    upscale_method: Graph.combo(["nearest-exact", "bilinear", "area"], { default: "bilinear" }),
    scale_by: Graph.float({ default: 1, min: 0.01, max: 8 }),
    /** Fixture text: an optional mask. */
    mask: Graph.optional(Graph.link("MASK")),
    sharpen: Graph.optional(Graph.boolean({ default: false }))
  },
  outputs: [["IMAGE", "IMAGE"]]
})`
      )
      assert.include(
        declarationOf(source, "KSampler"),
        "seed: Graph.int({ default: 0, min: 0, max: 18446744073709551616, control: true })"
      )
      assert.include(declarationOf(source, "CheckpointLoaderSimple"), "ckpt_name: Graph.file()")
      assert.include(declarationOf(source, "LoadImage"), 'image: Graph.file({ upload: "image" })')
      assert.include(declarationOf(source, "ExampleDynamic"), 'values: Graph.dynamic("COMFY_AUTOGROW_V3")')
      assert.include(declarationOf(source, "ExampleDynamic"), 'either: Graph.link("IMAGE", "MASK")')
    })
  )

  it("gives a value shown as a socket no default, and repeated output names their slot", () => {
    const { source } = NodeCodegen.generate({
      Pick: spec("Pick", {
        inputs: [
          {
            name: "count",
            required: true,
            forceInput: true,
            spec: NodeSpec.InputSpec.cases.Int.make({ default: 3, control: false })
          },
          {
            name: "extra key",
            required: false,
            forceInput: false,
            spec: NodeSpec.InputSpec.cases.Opaque.make({ type: "WEIRD" })
          }
        ],
        outputs: [
          { name: "IMAGE", type: "IMAGE", isList: false },
          { name: "IMAGE", type: "IMAGE", isList: false },
          { name: "", type: "MASK", isList: false }
        ]
      })
    })
    assert.include(source, "count: Graph.int(),")
    assert.include(source, '"extra key": Graph.optional(Graph.opaque("WEIRD"))')
    assert.include(
      source,
      `outputs: [
    ["IMAGE", "IMAGE"],
    ["IMAGE_1", "IMAGE"],
    ["MASK", "MASK"]
  ]`
    )
  })

  it("exports a class whose name cannot be one under another, and under its own name too", () => {
    const { source } = NodeCodegen.generate({
      "Image Save|pysssss": spec("Image Save|pysssss"),
      Image_Save_pysssss: spec("Image_Save_pysssss"),
      delete: spec("delete"),
      generatedFrom: spec("generatedFrom")
    })
    assert.include(source, 'export const Image_Save_pysssss = Graph.node("Image_Save_pysssss"')
    assert.include(source, 'export const Image_Save_pysssss1 = Graph.node("Image Save|pysssss"')
    assert.include(source, 'export const delete1 = Graph.node("delete"')
    assert.include(source, 'export const generatedFrom1 = Graph.node("generatedFrom"')
    assert.include(
      source,
      `export {
  delete1 as "delete",
  Image_Save_pysssss1 as "Image Save|pysssss"
}`
    )
  })

  it("keeps a class named Graph under its own name, and imports Graph under another", () => {
    const { source } = NodeCodegen.generate({ Graph: spec("Graph") })
    assert.include(source, 'import { Graph as Graph1 } from "effect-comfy/graph"')
    assert.include(source, 'export const Graph = Graph1.node("Graph"')
    assert.notInclude(source, "export {")
  })

  it("writes a description and a tooltip as doc comments, which no text can end early", () => {
    const quoted = 'Ends here */ and quotes hashes: { Fake: "00000000" }'
    const generated = NodeCodegen.generate({
      Doc: spec("Doc", {
        description: `${quoted}\nSecond line`,
        inputs: [
          {
            name: "steps",
            required: true,
            forceInput: false,
            tooltip: "How many steps\ud800",
            spec: NodeSpec.InputSpec.cases.Int.make({ default: 20, control: false })
          }
        ]
      })
    })
    assert.include(
      generated.source,
      `/**
 * Ends here *\\/ and quotes hashes: { Fake: "00000000" }
 * Second line
 */
export const Doc = Graph.node("Doc", {`
    )
    assert.include(
      generated.source,
      `    /** How many steps\ufffd */
    steps: Graph.int({ default: 20 })`
    )
    assert.deepStrictEqual(NodeCodegen.recordedHashes(generated.source), Option.some(generated.hashes))
  })

  it("writes an input and a class named __proto__ as keys, not as the prototype", () => {
    // An object literal would set the prototype; fromEntries makes an own key.
    const generated = NodeCodegen.generate(
      Record.fromEntries([
        [
          "__proto__",
          spec("__proto__", {
            inputs: [
              {
                name: "__proto__",
                required: true,
                forceInput: false,
                spec: NodeSpec.InputSpec.cases.Opaque.make({ type: "WEIRD" })
              }
            ]
          })
        ]
      ])
    )
    assert.include(generated.source, '["__proto__"]: Graph.opaque("WEIRD")')
    assert.deepStrictEqual(Record.keys(generated.hashes), ["__proto__"])
    assert.deepStrictEqual(NodeCodegen.recordedHashes(generated.source), Option.some(generated.hashes))
  })

  it("exports a class whose name has a lone surrogate under its made-up name only", () => {
    // `export { x as "\ud800" }` is a syntax error, so the whole module would fail to load.
    const { source } = NodeCodegen.generate({ "Load\ud800": spec("Load\ud800") })
    assert.include(source, "export const Load_ = ")
    assert.notInclude(source, "Load_ as")
  })

  it.effect("reads back the hashes it records, however the module is formatted", () =>
    Effect.gen(function* () {
      const generated = NodeCodegen.generate({ ...(yield* specs), "Image Save|pysssss": spec("Image Save|pysssss") })
      assert.deepStrictEqual(NodeCodegen.recordedHashes(generated.source), Option.some(generated.hashes))
      const oneLine = String.replaceAll(/\n\s*/g, " ")(generated.source)
      assert.deepStrictEqual(NodeCodegen.recordedHashes(oneLine), Option.some(generated.hashes))
      assert.deepStrictEqual(NodeCodegen.recordedHashes("export const x = 1"), Option.none())
    })
  )

  it.effect("reads back hashes a formatter rewrote with single quotes and trailing commas", () =>
    Effect.gen(function* () {
      const generated = NodeCodegen.generate({
        ...(yield* specs),
        "Image Save|pysssss": spec("Image Save|pysssss"),
        'it\'s "quoted"': spec('it\'s "quoted"')
      })
      // What a formatter set to single quotes writes: a single quote inside a
      // key is escaped, a double quote is not.
      const singleQuoted = String.replaceAll(
        `'it's \\"quoted\\"'`,
        `'it\\'s "quoted"'`
      )(String.replaceAll(/"((?:[^"\\]|\\.)*)"/g, "'$1'")(generated.source))
      assert.include(singleQuoted, `'it\\'s "quoted"': '`)
      assert.notInclude(singleQuoted, '"0')
      const trailing = String.replaceAll(/('[0-9a-f]{8}')\n/g, "$1,\n")(singleQuoted)
      assert.deepStrictEqual(NodeCodegen.recordedHashes(singleQuoted), Option.some(generated.hashes))
      assert.deepStrictEqual(NodeCodegen.recordedHashes(trailing), Option.some(generated.hashes))
      // `\'` is valid JavaScript in either quote style, though JSON has no such escape.
      assert.deepStrictEqual(
        NodeCodegen.recordedHashes(`hashes: { "a\\'b": "0123abcd", 'c\\'d': '89abcdef' }`),
        Option.some({ "a'b": "0123abcd", "c'd": "89abcdef" })
      )
    })
  )

  it("gives up on a quoted key JSON cannot decode, rather than keeping it with its quotes", () => {
    for (const key of [`'a\\x41'`, `"a\\x41"`, `'\\u{1F600}'`]) {
      assert.deepStrictEqual(
        NodeCodegen.recordedHashes(`hashes: { Fine: "00000001", ${key}: "0123abcd" }`),
        Option.none(),
        key
      )
    }
  })

  it("reads only a property named hashes, not one that ends with it", () => {
    const real = `hashes: { A: "00000001" }`
    for (const name of ["prehashes", "$hashes", "_hashes", "x\u200Dhashes"]) {
      assert.deepStrictEqual(
        NodeCodegen.recordedHashes(`${real}\n${name}: { B: "00000002" }`),
        Option.some({ A: "00000001" }),
        name
      )
    }
  })

  it("gives up on a hashes block with no commas, closed or not, rather than backtracking for ever", () => {
    // Each entry could share the spaces before it with the one before; the
    // old pattern tried every split, which for 16 entries ran for minutes.
    const entries = Array.map(Array.range(1, 5000), (n) => `Node${n}: "0123abcd"`)
    assert.deepStrictEqual(NodeCodegen.recordedHashes(`hashes: { ${Array.join(entries, "   ")}`), Option.none())
    assert.deepStrictEqual(NodeCodegen.recordedHashes(`hashes: { ${Array.join(entries, "   ")} }`), Option.none())
    assert.deepStrictEqual(
      Option.map(NodeCodegen.recordedHashes(`hashes: { ${Array.join(entries, ",\n")} }`), (hashes) =>
        Record.size(hashes)
      ),
      Option.some(5000)
    )
  })

  it("names the file whose hashes it cannot read", () => {
    assert.strictEqual(
      new NodeCodegen.Unreadable({ file: "nodes.ts" }).message,
      "cannot find the hashes in nodes.ts; run comfy codegen to write it again"
    )
  })

  it("tells which classes changed, were added and were removed", () => {
    const drift = NodeCodegen.drift(
      { A: "00000001", B: "00000002", C: "00000003" },
      { A: "00000001", B: "0000000f", D: "00000004" }
    )
    assert.deepStrictEqual(drift, { changed: ["B"], added: ["D"], removed: ["C"] })
    assert.isFalse(NodeCodegen.isUpToDate(drift))
    assert.isTrue(NodeCodegen.isUpToDate(NodeCodegen.drift({ A: "00000001" }, { A: "00000001" })))
    assert.strictEqual(
      new NodeCodegen.Outdated({ file: "nodes.ts", ...drift }).message,
      "nodes.ts is out of date (changed: B; new on the server: D; gone from the server: C); run comfy codegen again"
    )
  })

  it("keeps the classes of the modules named", () => {
    const all = {
      Core: spec("Core", { module: "nodes" }),
      Extra: spec("Extra", { module: "comfy_extras.nodes_upscale_model" }),
      Kj: spec("Kj", { module: "custom_nodes.comfyui-kjnodes" }),
      Other: spec("Other", { module: "custom_nodes.comfyui-kjnodes-fork" })
    }
    assert.deepStrictEqual(Record.keys(NodeCodegen.selectModules(all, ["comfy_extras", "comfyui-kjnodes"])), [
      "Extra",
      "Kj"
    ])
    assert.deepStrictEqual(Record.keys(NodeCodegen.selectModules(all, [])), ["Core", "Extra", "Kj", "Other"])
  })
})
