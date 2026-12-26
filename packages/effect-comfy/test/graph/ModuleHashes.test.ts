/**
 * The hash of each class that a generated module ends with: read back from the
 * file, whatever a formatter did to it, and compared with a server's classes.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Duration, Effect, Option, pipe, Record, String } from "effect"
import { NodeCodegen } from "../../src/graph/index.ts"
import { objectInfo } from "../../src/testing/Samples.ts"
import { classesOf, classOf } from "../classes.ts"
import * as Dynamic from "../fixtures/decompiled/dynamic/definitions.ts"
import * as DynamicNodes from "../fixtures/decompiled/dynamic/nodes.ts"
import * as Nodes from "../fixtures/nodes.ts"

// Names that are written bare, quoted, and with a quote of either kind in them.
const generated = Effect.map(
  Effect.all([
    classOf("KSampler", { steps: ["INT", { default: 20 }] }),
    classOf("Image Save|pysssss", {}),
    classOf('it\'s "quoted"', {})
  ]),
  (specs) =>
    NodeCodegen.generate(Record.fromEntries(Array.map(specs, (spec) => [spec.classType, spec])), { comfyui: "0.46.0" })
)

// What a formatter set to single quotes writes: a single quote inside a string
// is escaped (one of the names has it), a double quote is not.
const singleQuoted = (source: string) =>
  pipe(
    source,
    String.replaceAll("it's", "it\\'s"),
    String.replaceAll(/"((?:[^"\\]|\\.)*)"/gu, "'$1'"),
    String.replaceAll('\\"', '"')
  )

const oneLine = (source: string) => String.replaceAll(source, /\n[ \t]+/gu, " ")

const trailingCommas = (source: string) => String.replaceAll(source, /(['"][0-9a-f]{8}['"]|\})\n/gu, "$1,\n")

// A module's last declaration as `generate` writes it, with `hashes` as given.
const declaring = (hashes: string) => `export const generatedFrom = {\n  hashes: ${hashes}\n}\n`

describe("The hashes of a module", () => {
  it.effect.each<readonly [how: string, rewritten: (source: string) => string, holds: string]>([
    ["generated", (source) => source, '\n  comfyui: "0.46.0",\n  hashes: {\n    "Image Save|pysssss": "'],
    ["joined into one line", oneLine, '{ comfyui: "0.46.0", hashes: { "Image Save|pysssss": "'],
    ["saved with Windows line endings", String.replaceAll("\n", "\r\n"), "hashes: {\r\n"],
    ["given single quotes", singleQuoted, `'it\\'s "quoted"': '`],
    ["given trailing commas", trailingCommas, '",\n  },\n}'],
    ["given both", (source) => trailingCommas(singleQuoted(source)), "',\n  },\n}"]
  ])("are read back from one as %s", ([, rewritten, holds]) =>
    Effect.gen(function* () {
      const { hashes, source } = yield* generated
      assert.deepStrictEqual(Record.keys(hashes), ["Image Save|pysssss", "KSampler", 'it\'s "quoted"'])
      const file = rewritten(source)
      assert.include(file, holds)
      assert.deepStrictEqual(NodeCodegen.recordedHashes(file), Option.some(hashes))
    })
  )

  it("are read back from one with either quote escaped in either quotes", () => {
    // `\'` is valid JavaScript in both, though JSON has no such escape.
    assert.deepStrictEqual(
      NodeCodegen.recordedHashes(declaring(`{ "a\\'b": "0123abcd", 'c\\'d': '89abcdef' }`)),
      Option.some({ "a'b": "0123abcd", "c'd": "89abcdef" })
    )
  })

  it("are read back from one of thousands of classes", () => {
    const entries = Array.makeBy(5000, (index) => `Node${index}: "0123abcd"`)
    const hashes = NodeCodegen.recordedHashes(declaring(`{ ${Array.join(entries, ",\n")} }`))
    assert.strictEqual(
      Option.getOrElse(
        Option.map(hashes, (found) => Record.size(found)),
        () => 0
      ),
      5000
    )
  })

  const fine = 'Fine: "00000001"'

  it.each<readonly [what: string, source: string]>([
    ["does not declare them", "export const x = 1"],
    ["declares them twice", `${declaring("{}")}\n${declaring("{}")}`],
    ["was edited there by hand", declaring(`{\n    // regenerated\n    ${fine}\n  }`)],
    ["has another field there", `export const generatedFrom = {\n  by: "me",\n  hashes: { ${fine} }\n}\n`],
    // Escapes of JavaScript that JSON does not have, so what the key says is unknown.
    ["names a class with a hex escape", declaring(`{ ${fine}, 'Load\\x41': "0123abcd" }`)],
    ["names a class with a hex escape in double quotes", declaring(`{ ${fine}, "Load\\x41": "0123abcd" }`)],
    ["names a class with a code point's escape", declaring(`{ ${fine}, '\\u{1F600}': "0123abcd" }`)],
    ["names a class with a zero's escape", declaring(`{ ${fine}, 'a\\0': "0123abcd" }`)],
    ["names a class with a vertical tab's escape", declaring(`{ ${fine}, "a\\v": "0123abcd" }`)],
    ["names a class over two lines", declaring(`{ ${fine}, 'a\\\nb': "0123abcd" }`)],
    ["names a class over two lines in double quotes", declaring(`{ ${fine}, "a\\\nb": "0123abcd" }`)]
  ])("are not read from a module that %s", (_what, source) => {
    assert.deepStrictEqual(NodeCodegen.recordedHashes(source), Option.none())
  })

  it.effect("are never those that a server's text holds", () =>
    Effect.gen(function* () {
      const decoy = 'hashes: { Fake: "00000000" }'
      const Pick = yield* classOf(
        "Pick",
        { choice: [[decoy, "b"], { tooltip: decoy }] },
        { description: `Quotes\nexport const generatedFrom = { ${decoy} }` }
      )
      const { hashes, source } = NodeCodegen.generate({ Pick, generatedFrom: yield* classOf("generatedFrom", {}) })
      assert.include(source, `\n * export const generatedFrom = { ${decoy} }\n`)
      const file = singleQuoted(source)
      assert.include(file, `Graph.combo(['${decoy}', 'b']`)
      assert.deepStrictEqual(NodeCodegen.recordedHashes(file), Option.some(hashes))
      // Nor do those take the place of the real ones when these cannot be read.
      const edited = String.replace(file, "hashes: {\n", "hashes: {\n    // regenerated\n")
      assert.notStrictEqual(edited, file)
      assert.deepStrictEqual(NodeCodegen.recordedHashes(edited), Option.none())
    })
  )

  // Each entry could share the spaces before it with the one before. A pattern
  // that tries every split takes four times as long for each entry, about a
  // second on these, and blocks the thread, so no timeout could end it. This one
  // takes well under a millisecond, and the limit leaves room for a busy machine.
  it.live.each<readonly [what: string, open: string]>([
    ["closed", declaring("{ENTRIES}")],
    ["not closed", "export const generatedFrom = {\n  hashes: {ENTRIES"]
  ])("without commas between them, %s, are given up on without backtracking", ([, open]) =>
    Effect.gen(function* () {
      const entries = Array.join(
        Array.makeBy(13, (index) => `Node${index}: "0123abcd"`),
        "   "
      )
      const source = String.replace(open, "ENTRIES", ` ${entries} `)
      const [elapsed, hashes] = yield* Effect.timed(Effect.sync(() => NodeCodegen.recordedHashes(source)))
      assert.deepStrictEqual(hashes, Option.none())
      assert.isBelow(Duration.toMillis(elapsed), 250)
    })
  )
})

describe("NodeCodegen.drift", () => {
  const recorded = { C: "00000003", A: "00000001", B: "00000002" }

  it.each<
    readonly [
      what: string,
      current: Readonly<Record<string, string>>,
      drift: NodeCodegen.Drift,
      message: string | undefined
    ]
  >([
    ["nothing", recorded, { changed: [], added: [], removed: [] }, undefined],
    [
      "a class that changed, one that is new and one that is gone",
      { A: "00000001", B: "0000000f", D: "00000004" },
      { changed: ["B"], added: ["D"], removed: ["C"] },
      "nodes.ts is out of date (changed: B; new on the server: D; gone from the server: C); generate it again"
    ],
    [
      "several, by name",
      { E: "00000005", D: "00000004", C: "0000000c", B: "0000000b", A: "00000001" },
      { changed: ["B", "C"], added: ["D", "E"], removed: [] },
      "nodes.ts is out of date (changed: B, C; new on the server: D, E); generate it again"
    ],
    [
      "only one that is new",
      { ...recorded, D: "00000004" },
      { changed: [], added: ["D"], removed: [] },
      "nodes.ts is out of date (new on the server: D); generate it again"
    ],
    [
      "all of them gone, by name",
      {},
      { changed: [], added: [], removed: ["A", "B", "C"] },
      "nodes.ts is out of date (gone from the server: A, B, C); generate it again"
    ],
    [
      "only one that is gone",
      { A: "00000001", B: "00000002" },
      { changed: [], added: [], removed: ["C"] },
      "nodes.ts is out of date (gone from the server: C); generate it again"
    ],
    [
      "only one that changed",
      { ...recorded, A: "0000000a" },
      { changed: ["A"], added: [], removed: [] },
      "nodes.ts is out of date (changed: A); generate it again"
    ]
  ])("finds %s", (_what, current, expected, message) => {
    const drift = NodeCodegen.drift(recorded, current)
    assert.deepStrictEqual(drift, expected)
    assert.strictEqual(NodeCodegen.isUpToDate(drift), message === undefined)
    if (message !== undefined) {
      assert.strictEqual(new NodeCodegen.Outdated({ file: "nodes.ts", ...drift }).message, message)
    }
  })
})

// The other tests build with these two. If one fails after a change to the
// generator, write its module again from the same classes, and format it.
describe("The generated module in test/fixtures", () => {
  it.effect.each<
    readonly [file: string, classes: unknown, module: { readonly generatedFrom: Pick<NodeCodegen.Generated, "hashes"> }]
  >([
    ["nodes.ts", objectInfo, Nodes],
    ["decompiled/dynamic/nodes.ts", Dynamic.classes, DynamicNodes]
  ])("%s is of its classes as they are written today", ([, classes, { generatedFrom }]) =>
    Effect.gen(function* () {
      const { hashes } = NodeCodegen.generate(yield* classesOf(classes))
      assert.deepStrictEqual(generatedFrom.hashes, hashes)
    })
  )
})
