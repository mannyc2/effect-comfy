/**
 * What a node of a workflow holds, as the arguments of a call of its class
 * (`GraphCodegen`), or, where the class would not take it or would send
 * something else, as a node that is not checked, with why. Either way the code
 * builds the node it was written from.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, String } from "effect"
import type { GraphCodegen } from "../../src/graph/index.ts"
import { classOf, type Inputs } from "../classes.ts"
import { canonical } from "./canonical.ts"
import { asCode } from "./written.ts"

/** An input as a server declares it. */
type Declared = readonly [type: unknown, settings?: Inputs]

const whole: Declared = ["INT", { default: 5 }]
const needed: Declared = ["INT", {}]
const choice: Declared = ["COMBO", { options: ["fast", "slow"] }]
const file: Declared = ["COMBO", { options: [] }]

const png = { key: "png", inputs: { required: { level: ["INT", { default: 6 }] } } }
const exr = { key: "exr", inputs: { required: { bits: ["INT", {}] } } }
const avif = {
  key: "avif",
  inputs: { required: { mode: ["COMFY_DYNAMICCOMBO_V3", { options: [{ key: "still" }, png] }] } }
}
const option: Declared = ["COMFY_DYNAMICCOMBO_V3", { options: [png, exr, avif] }]

const autogrow = (template: Inputs): Declared => ["COMFY_AUTOGROW_V3", { template }]

// ComfyUI makes a socket of each value that an Autogrow copies.
const copied = { required: { value: ["FLOAT", { forceInput: true }] } }
const numbered = (min: number) => autogrow({ input: copied, prefix: "v", min, max: 4 })
const byName = (min: number) => autogrow({ input: copied, names: ["low", "high"], min })
const optionalCopies = autogrow({ input: { optional: { value: ["FLOAT", {}] } }, prefix: "v", min: 1, max: 4 })

const rows = (min: number): Declared => [
  "COMFY_DYNAMICGROUP_V3",
  { template: { required: { file, strength: ["FLOAT", { default: 1 }] } }, min, max: 3 }
]

// One that cannot be read, for want of a minimum.
const unreadable = autogrow({ input: copied, prefix: "v" })

const letters = (length: number) => String.repeat("x", length)

// A node of a class whose one input is `it`, beside a picture and its mask to
// read, as code. The code builds the same two nodes.
const written = Effect.fnUntraced(function* (declared: Declared, held: Inputs, options?: GraphCodegen.Options) {
  const specs = {
    Made: yield* classOf("Made", { it: declared }),
    Photo: yield* classOf("Photo", {}, { output: ["IMAGE", "MASK"] })
  }
  const workflow = {
    "8": { class_type: "Photo", inputs: {}, _meta: { title: "Photo" } },
    "9": { class_type: "Made", inputs: held, _meta: { title: "Made" } }
  }
  const { nodes, source, unchecked, workflow: built } = yield* asCode(workflow, specs, options)
  const statement = Option.map(
    Array.findFirst(nodes, ({ nodeId }) => nodeId === "9"),
    ({ end, start }) => String.slice(source, start, end)
  )
  return { source, statement: Option.getOrElse(statement, () => ""), unchecked, built, workflow }
})

describe("What a node holds", () => {
  it.effect.each<readonly [what: string, declared: Declared, held: Inputs, given: string]>([
    ["a number", whole, { it: 7 }, "{ it: 7 }"],
    ["a number at its default, left out", whole, { it: 5 }, ""],
    // ComfyUI's largest seed, 2^64 - 1, which JSON reads as 2^64.
    [
      "a number past what is exact, as the one it is",
      whole,
      { it: Number("18446744073709551615") },
      "{ it: 18446744073709551616 }"
    ],
    ["a text", ["STRING", {}], { it: "a\nfox" }, '{ it: "a\\nfox" }'],
    ["a text with double quotes, in single ones", ["STRING", {}], { it: 'say "hi"' }, `{ it: 'say "hi"' }`],
    ["a text with more double quotes than single ones", ["STRING", {}], { it: `"it's"` }, `{ it: '"it\\'s"' }`],
    ["a text with an invisible character, as its escape", ["STRING", {}], { it: "a\u{200B}b" }, '{ it: "a\\u200Bb" }'],
    ["a switch", ["BOOLEAN", { default: false }], { it: true }, "{ it: true }"],
    ["a choice", choice, { it: "slow" }, '{ it: "slow" }'],
    ["a file, whichever the server has", file, { it: "never-seen.png" }, '{ it: "never-seen.png" }'],
    [
      "anything for one that cannot be read",
      ["INT", { min: "low" }],
      { it: { a: [1], b: null } },
      "{ it: { a: [1], b: null } }"
    ],
    // Only what holds a list and nothing else is that list.
    [
      "an object that is no list",
      ["INT", { min: "low" }],
      { it: { __value__: [1], more: 2 } },
      "{ it: { __value__: [1], more: 2 } }"
    ],
    [
      "what JSON cannot hold, as undefined",
      ["INT", { min: "low" }],
      { it: { a: undefined } },
      "{ it: { a: undefined } }"
    ],
    ["a list", ["CURVE", { default: [0, 1] }], { it: { __value__: [1, 0] } }, "{ it: [1, 0] }"],
    ["a list at its default, left out", ["CURVE", { default: [0, 1] }], { it: { __value__: [0, 1] } }, ""],
    ["a link", ["IMAGE", {}], { it: ["8", 0] }, "{ it: image }"],
    ["a link to one of its types", ["MASK,LATENT", {}], { it: ["8", 1] }, "{ it: photo.MASK }"],
    ["a link for a value", ["*", {}], { it: ["8", 0] }, "{ it: image }"],
    ["a link for one that cannot be read", ["INT", { min: "low" }], { it: ["8", 0] }, "{ it: image }"],
    ["an option that adds nothing but defaults, by its key", option, { it: "png", "it.level": 6 }, '{ it: "png" }'],
    ["an option with what it adds", option, { it: "png", "it.level": 9 }, "{ it: { png: { level: 9 } } }"],
    [
      "an option within an option",
      option,
      { it: "avif", "it.mode": "png", "it.mode.level": 9 },
      "{ it: { avif: { mode: { png: { level: 9 } } } } }"
    ],
    ["numbered copies in a list", numbered(1), { "it.v0": 1, "it.v1": 2 }, "{ it: [1, 2] }"],
    ["numbered copies with one left out", numbered(0), { "it.v0": 1, "it.v2": 3 }, "{ it: [1, undefined, 3] }"],
    ["named copies by name", byName(0), { "it.high": 2 }, "{ it: { high: 2 } }"],
    ["no copies, where none is needed", numbered(0), {}, ""],
    ["no copies, where each may be left out", optionalCopies, {}, ""],
    // The compiler points at these.
    ["no copies where some are needed, as none", numbered(1), {}, "{ it: [] }"],
    ["no named copies where some are needed, as none", byName(1), {}, "{ it: {} }"],
    [
      "rows in a list, without their defaults",
      rows(1),
      { "it.1.file": "b", "it.1.strength": 1, "it.0.file": "a", "it.0.strength": 0.5 },
      '{ it: [{ file: "a", strength: 0.5 }, { file: "b" }] }'
    ],
    ["no rows, where none is needed", rows(0), {}, ""],
    ["no rows where one is needed, as none", rows(1), {}, "{ it: [] }"],
    [
      "what is under one that cannot be read, by its dotted names",
      unreadable,
      { "it.v0": 1, "it.v1": ["8", 0] },
      '{ "it.v0": 1, "it.v1": image }'
    ],
    ["nothing under one that cannot be read", unreadable, {}, ""]
  ])("is given to its class: %s", ([, declared, held, given]) =>
    Effect.gen(function* () {
      const { built, statement, unchecked, workflow } = yield* written(declared, held)
      assert.deepStrictEqual(unchecked, [])
      assert.strictEqual(String.replaceAll(statement, /\n\s*/gu, " "), `const made = Nodes.Made(${given})`)
      assert.deepStrictEqual(canonical(built), canonical(workflow))
    })
  )

  it.effect.each<readonly [declared: Declared, held: Inputs, reason: string]>([
    [needed, {}, 'the workflow leaves out "it", which Made needs'],
    [whole, {}, 'the workflow leaves out "it", which Made would send as 5'],
    [whole, { it: 5, more: 1 }, 'the workflow gives "more", which Made does not declare'],
    [whole, { it: 5, more: 1, most: 2 }, 'the workflow gives "more" and "most", which Made does not declare'],
    [whole, { it: "wide" }, 'Made does not take "wide" for "it"'],
    [["FLOAT", {}], { it: true }, 'Made does not take true for "it"'],
    [["STRING", {}], { it: 7 }, 'Made does not take 7 for "it"'],
    [["BOOLEAN", {}], { it: "true" }, 'Made does not take "true" for "it"'],
    [choice, { it: "medium" }, 'Made does not take "medium" for "it"'],
    [file, { it: 7 }, 'Made does not take 7 for "it"'],
    [["IMAGE", {}], { it: "cat.png" }, 'Made does not take "cat.png" for "it"'],
    [["IMAGE", {}], { it: letters(38) }, `Made does not take "${letters(38)}" for "it"`],
    [["IMAGE", {}], { it: letters(39) }, `Made does not take "${letters(36)}... for "it"`],
    // A list is shown as the list it wraps, and cut short.
    [
      whole,
      { it: { __value__: ["a long list", "of several", "long texts"] } },
      'Made does not take ["a long list", "of several", "long t... for "it"'
    ],
    [["IMAGE", {}], { it: ["8", 1] }, '"it" takes IMAGE, and its link gives MASK'],
    [["MASK,LATENT", {}], { it: ["8", 0] }, '"it" takes MASK or LATENT, and its link gives IMAGE'],
    [option, {}, 'the workflow leaves out "it", which Made needs'],
    [option, { it: "gif" }, '"it" holds "gif", which is not one of its options'],
    [option, { it: ["8", 0] }, '"it" is linked, and a DynamicCombo takes no link'],
    [option, { it: "png" }, 'the workflow leaves out "it.level", which Made would send as 6'],
    [option, { it: "exr" }, 'the workflow leaves out "it.bits", which Made needs'],
    [option, { it: "exr", "it.bits": "16" }, 'Made does not take "16" for "it.bits"'],
    [option, { it: "png", "it.level": 6, "it.bits": 16 }, 'the workflow gives "it.bits", which Made does not declare'],
    [numbered(0), { "it.v0": "one" }, 'Made does not take "one" for "it.v0"'],
    [numbered(0), { "it.v4": 1 }, 'the workflow gives "it.v4", which Made does not declare'],
    [byName(0), { "it.middle": 1 }, 'the workflow gives "it.middle", which Made does not declare'],
    [rows(0), { "it.0.strength": 1 }, 'the workflow leaves out "it.0.file", which Made needs'],
    [rows(0), { "it.1.file": "b", "it.1.strength": 1 }, 'the workflow leaves out "it.0.file", which Made needs'],
    [rows(0), { "it.3.file": "d" }, 'the workflow gives "it.3.file", which Made does not declare'],
    [rows(0), { "it.00.file": "a" }, 'the workflow gives "it.00.file", which Made does not declare'],
    [unreadable, { it: 1 }, 'the workflow gives "it", which Made does not declare']
  ])("is not checked, and says why: %j holding %j", ([declared, held, reason]) =>
    Effect.gen(function* () {
      const { built, source, statement, unchecked, workflow } = yield* written(declared, held)
      assert.deepStrictEqual(unchecked, [{ nodeId: "9", classType: "Made", reason }])
      assert.match(statement, /^const made = Graph\.unchecked\("Made"/u)
      assert.include(source, `\n// Not checked: ${reason}.\n${statement}`)
      assert.deepStrictEqual(canonical(built), canonical(workflow))
    })
  )

  it.effect.each<
    readonly [
      what: string,
      declared: Declared,
      held: Inputs,
      options: GraphCodegen.Options,
      given: string,
      sent: Inputs
    ]
  >([
    ["a default the workflow leaves out", whole, {}, { omitDefaults: true }, "", { it: 5 }],
    [
      "a default of an option that the workflow leaves out",
      option,
      { it: "png" },
      { omitDefaults: true },
      '{ it: "png" }',
      { it: "png", "it.level": 6 }
    ],
    [
      "a default someone wants to see",
      whole,
      { it: 5 },
      { keepDefault: (nodeId, input) => nodeId === "9" && input === "it" },
      "{ it: 5 }",
      { it: 5 }
    ],
    [
      "a default of an option that someone wants to see",
      option,
      { it: "png", "it.level": 6 },
      { keepDefault: (_, input) => input === "it.level" },
      "{ it: { png: { level: 6 } } }",
      { it: "png", "it.level": 6 }
    ]
  ])("is given as asked: %s", ([, declared, held, options, given, sent]) =>
    Effect.gen(function* () {
      const { built, statement, unchecked } = yield* written(declared, held, options)
      assert.deepStrictEqual(unchecked, [])
      assert.strictEqual(statement, `const made = Nodes.Made(${given})`)
      assert.deepStrictEqual(built["2"]?.inputs, sent)
    })
  )

  it.effect("is nothing for optional inputs that the workflow leaves out", () =>
    Effect.gen(function* () {
      const optional = { needed, image: ["IMAGE", {}], option, copies: numbered(0), rows: rows(0), unreadable }
      const specs = { Made: yield* classOf("Made", {}, { optional }) }
      const { source, unchecked } = yield* asCode({ "1": { class_type: "Made", inputs: {} } }, specs)
      assert.deepStrictEqual(unchecked, [])
      assert.include(source, "\nconst made = Nodes.Made()\n")
    })
  )

  it.effect("is not checked for a class that the server lacks, whose outputs are read by number", () =>
    Effect.gen(function* () {
      const inputs = { "7": 7, "a-b": "a-b", "": "", null: null, plain: "plain", sizes: { __value__: [512, 768] } }
      const workflow = {
        "1": { class_type: "MadeUp", inputs, _meta: { title: "Made Up" } },
        "2": { class_type: "Save", inputs: { it: ["1", 1] }, _meta: { title: "Save" } }
      }
      const specs = { Save: yield* classOf("Save", { it: ["IMAGE", {}] }) }
      const { source, unchecked, workflow: built } = yield* asCode(workflow, specs)
      const reason = '"MadeUp" is not in the node list'
      assert.deepStrictEqual(unchecked, [{ nodeId: "1", classType: "MadeUp", reason }])
      // None of these is a name alone, `{ plain }`, though its value is written as the name is.
      assert.include(
        source,
        `
// Not checked: ${reason}.
const madeUp = Graph.unchecked(
  "MadeUp",
  { "7": 7, "a-b": "a-b", "": "", null: null, plain: "plain", sizes: [512, 768] },
  "Made Up"
)
const save = Nodes.Save({ it: madeUp.output(1) })
`
      )
      assert.deepStrictEqual(canonical(built), canonical(workflow))
    })
  )

  // ComfyUI takes any class name, so one may try to end the comment it is in.
  it.effect.each(["\r", "\r\n", "\n", "\u2028", "\u2029"])("stays in the comment that says why, past %j", (ending) =>
    Effect.gen(function* () {
      const classType = `Evil${ending}throw 1 //`
      const specs = { [classType]: yield* classOf(classType, { it: needed }) }
      const { source, workflow } = yield* asCode({ "1": { class_type: classType, inputs: {} } }, specs)
      assert.include(source, '\n// Not checked: the workflow leaves out "it", which Evil\n// throw 1 // needs.\n')
      assert.strictEqual(workflow["1"]?.class_type, classType)
    })
  )
})
