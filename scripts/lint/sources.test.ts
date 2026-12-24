import { Array, Option, String } from "effect"
import type { Expression } from "oxc-parser"
import { assert, describe, it } from "vitest"
import {
  callOf as callOfNode,
  exportedDeclarationOf,
  isFunctionExpression as isFunctionNode,
  sourceModuleOf,
  taggedOfInit as taggedOfNode
} from "./sources.ts"

// What a file's source exports under each name, as the module it comes from and its name there.
const exportsIn = (text: string): Array<readonly [string, readonly [from: string, name: string]]> => [
  ...sourceModuleOf(text).exports
]

// The text of a node of `text`, empty without one.
const written = (text: string, node: Option.Option<{ readonly start: number; readonly end: number }>): string =>
  Option.match(node, { onNone: () => "", onSome: ({ end, start }) => String.slice(text, start, end) })

// Each top-level declaration of a file's source, with its type and value as the source writes them.
const declaredIn = (text: string) =>
  Array.map([...sourceModuleOf(text).declarations.values()], ({ init, type, ...declaration }) => ({
    ...declaration,
    type: written(text, type),
    init: written(text, init)
  }))

// The value of each top-level declaration of a file's source, by name.
const initsIn = (text: string): Array<readonly [name: string, init: string]> =>
  Array.map(declaredIn(text), ({ name, init }) => [name, init] as const)

// What a reader gives for `init`, read as the value of a const.
const readInit = <A>(init: string, read: (init: Expression) => A): A =>
  read(
    Option.getOrThrow(
      Option.getOrThrow(Array.head([...sourceModuleOf(`const a = ${init}`).declarations.values()])).init
    )
  )

const isFunctionExpression = (init: string) => readInit(init, (node) => isFunctionNode(node))
const callOf = (init: string) => readInit(init, (node) => callOfNode(node))
const taggedOfInit = (init: string) => readInit(init, (node) => taggedOfNode(node))

describe("sourceModuleOf", () => {
  it("splits a const's type from its value at the assignment, not at an arrow", () => {
    assert.deepStrictEqual(declaredIn("export const f: <A>(a: A) => Array<A> = (a) => [a]\n"), [
      {
        name: "f",
        isFunctionDeclaration: false,
        type: "<A>(a: A) => Array<A>",
        init: "(a) => [a]"
      }
    ])
  })

  it("reads a statement up to the next line that is not indented, and skips comments", () => {
    const text = Array.join(
      [
        "/** A schema. */",
        "export const Shape = Schema.Union([Circle, Square]).pipe(",
        "  // the tag",
        '  Schema.toTaggedUnion("_tag")',
        ")",
        "export function* gen() {}",
        "export async function load() {}",
        ""
      ],
      "\n"
    )
    assert.deepStrictEqual(
      Array.map(declaredIn(text), ({ name, init, isFunctionDeclaration }) => [name, init, isFunctionDeclaration]),
      [
        ["Shape", 'Schema.Union([Circle, Square]).pipe(\n  // the tag\n  Schema.toTaggedUnion("_tag")\n)', false],
        ["gen", "", true],
        ["load", "", true]
      ]
    )
  })

  it("keeps a statement apart from the next when a quote in it cannot be paired", () => {
    const text = 'export const pattern = /"([^"]+)"/u\nexport const f = <T extends Array<string>>(t: T) => t\n'
    assert.deepStrictEqual(
      Array.map(exportsIn(text), ([name]) => name),
      ["pattern", "f"]
    )
    assert.deepStrictEqual(
      Array.map(initsIn(text), ([, init]) => isFunctionExpression(init)),
      [false, true]
    )
  })

  it("keeps a backtick in a regex literal from reaching the next statement", () => {
    const text = "const tick = /`/u\nexport const decode = (text: string) => text // read as `decode`\n"
    assert.deepStrictEqual(initsIn(text), [
      ["tick", "/`/u"],
      ["decode", "(text: string) => text"]
    ])
  })

  it("keeps the slashes of a regex literal, and skips code a block comment holds at the margin", () => {
    const text = "/*\nexport const old = () => 1\n*/\nexport const url = /^https?:\\/\\//u\n"
    assert.deepStrictEqual(initsIn(text), [["url", "/^https?:\\/\\//u"]])
  })

  it("reads an overloaded function once, as a function declaration", () => {
    const text =
      "export function f(a: string): string\nexport function f(a: number): number\nexport function f(a: unknown) {\n  return a\n}\n"
    assert.deepStrictEqual(exportsIn(text), [["f", ["", "f"]]])
    assert.isTrue(sourceModuleOf(text).declarations.get("f")?.isFunctionDeclaration)
  })

  it("reads each declarator of a statement, and names outside ASCII", () => {
    const text =
      "export const none = 0,\n  twice = (n: number): number => n * 2\nexport const café = (name: string) => name\n"
    assert.deepStrictEqual(initsIn(text), [
      ["none", "0"],
      ["twice", "(n: number): number => n * 2"],
      ["café", "(name: string) => name"]
    ])
  })

  it("reads export lists, with or without `from`, and the comments inside them", () => {
    const text = Array.join(
      [
        "const helper = (text: string) => text",
        "export { helper, helper as renamed, type Kind }",
        "export {",
        "  /** Documented, as `RpcMcp` documents `toolName`. */",
        "  twice",
        '} from "./functions.ts"',
        'export * from "./tagged.ts"',
        'export type { Hidden } from "./types.ts"',
        ""
      ],
      "\n"
    )
    const module = sourceModuleOf(text)
    assert.deepStrictEqual(exportsIn(text), [
      ["helper", ["", "helper"]],
      ["renamed", ["", "helper"]],
      ["twice", ["./functions.ts", "twice"]]
    ])
    assert.deepStrictEqual(module.reexports, ["./tagged.ts"])
    assert.deepStrictEqual([...module.declarations.keys()], ["helper"])
  })

  it("reads namespace and named imports as values, over several lines, without type-only ones", () => {
    const { imports } = sourceModuleOf(
      'import * as Http from "./internal/http.ts"\nimport {\n  Array,\n  // The schemas.\n  Schema as S,\n  type Option\n} from "effect"\nimport type { Layer } from "effect"\n'
    )
    assert.deepStrictEqual(
      [...imports],
      [
        ["Http", ["./internal/http.ts", "*"]],
        ["Array", ["effect", "Array"]],
        ["S", ["effect", "Schema"]]
      ]
    )
  })

  it("tells division after ++, -- or closing > apart from regexes, and lexes regexes after / and control headers", () => {
    const text = Array.join(
      [
        "export const inc = a++ / 2, afterInc = (n: number) => n / 2",
        "export const dec = a-- / 2, afterDec = (n: number) => n / 2",
        'export const ratio = a / /"/.source.length, afterDivRegex = (n: number) => n',
        "export const generic = f<number> / 2, afterGeneric = (n: number) => n / 2",
        "export const ifParen = (x: string) => { if (x) /[(]/u.test(x) }, ifTick = (x: string) => { if (x) /`/u.test(x) }, afterIf = (y: number) => y",
        "export const loops = (x: string) => { while (x) /[(]/u.test(x); for (let i = 0; i < 1; i++) /`/u.test(x) }, afterLoops = (y: number) => y",
        "export const withMethod = arr.with(0, 1) / 2, afterWithMethod = (n: number) => n / 2",
        ""
      ],
      "\n"
    )
    assert.deepStrictEqual(
      Array.map(exportsIn(text), ([name]) => name),
      [
        "inc",
        "afterInc",
        "dec",
        "afterDec",
        "ratio",
        "afterDivRegex",
        "generic",
        "afterGeneric",
        "ifParen",
        "ifTick",
        "afterIf",
        "loops",
        "afterLoops",
        "withMethod",
        "afterWithMethod"
      ]
    )
  })

  it("requires a separator after function, and reads spaced generator stars", () => {
    const text = "functionCall(1)\nexport function *gen() {}\nexport function * spaced() {}\n"
    assert.deepStrictEqual(exportsIn(text), [
      ["gen", ["", "gen"]],
      ["spaced", ["", "spaced"]]
    ])
    assert.deepStrictEqual([...sourceModuleOf(text).declarations.keys()], ["gen", "spaced"])
  })

  it("reads single-quoted module specifiers", () => {
    const text = Array.join(
      [
        "import * as B from './b.ts'",
        "import { b } from './b.ts'",
        "export { b } from './b.ts'",
        "export * from './b.ts'",
        ""
      ],
      "\n"
    )
    const module = sourceModuleOf(text)
    assert.deepStrictEqual(
      [...module.imports],
      [
        ["B", ["./b.ts", "*"]],
        ["b", ["./b.ts", "b"]]
      ]
    )
    assert.deepStrictEqual(exportsIn(text), [["b", ["./b.ts", "b"]]])
    assert.deepStrictEqual(module.reexports, ["./b.ts"])
  })

  it("reads nothing from a file with a syntax error", () => {
    const module = sourceModuleOf("export const f = () => 1\nexport { bad } from notQuoted\n")
    assert.deepStrictEqual([...module.declarations], [])
    assert.deepStrictEqual([...module.exports], [])
  })

  it("reads what `declare` declares", () => {
    const text = "export declare const f: (n: number) => number\nexport declare function g(n: number): number\n"
    assert.deepStrictEqual(declaredIn(text), [
      { name: "f", isFunctionDeclaration: false, type: "(n: number) => number", init: "" },
      { name: "g", isFunctionDeclaration: true, type: "", init: "" }
    ])
  })

  it("does not read the code a template literal holds at the margin", () => {
    const text = Array.join(
      [
        "export const text = trim(`",
        'import { a } from "./a.ts"',
        "export const b = 1",
        'export * from "./c.ts"',
        "`)",
        ""
      ],
      "\n"
    )
    const module = sourceModuleOf(text)
    assert.deepStrictEqual([...module.declarations.keys()], ["text"])
    assert.deepStrictEqual(exportsIn(text), [["text", ["", "text"]]])
    assert.deepStrictEqual([...module.imports], [])
    assert.deepStrictEqual(module.reexports, [])
  })

  it("reads a const's value inside a cast", () => {
    const text = Array.join(
      [
        "export const f = ((a) => a) as F",
        "export const g = function() {} as unknown as G",
        "export const h = make(1)!",
        "export const i = ((a) => a) satisfies I",
        ""
      ],
      "\n"
    )
    assert.deepStrictEqual(initsIn(text), [
      ["f", "(a) => a"],
      ["g", "function() {}"],
      ["h", "make(1)"],
      ["i", "(a) => a"]
    ])
  })

  it("reads a value that goes on at the margin", () => {
    const init = "dual(2, (self: Box, f: F): G =>\n(input) => f(self, input))"
    assert.deepStrictEqual(initsIn(`export const map = ${init}\n`), [["map", init]])
  })

  it("does not take a call's type arguments for a second const", () => {
    const text = "export const g = make(kind)<number, string>((m) => m)\n"
    assert.deepStrictEqual(initsIn(text), [["g", "make(kind)<number, string>((m) => m)"]])
  })

  it("keeps tokens apart when stripping block comments", () => {
    const text =
      "export /* comment */ const f = (x: number) => x\nexport/*c*/const g = (x: number) => x\nexport /* comment */ function /* c */ h() {}\n"
    assert.deepStrictEqual(exportsIn(text), [
      ["f", ["", "f"]],
      ["g", ["", "g"]],
      ["h", ["", "h"]]
    ])
    assert.deepStrictEqual(initsIn(text), [
      ["f", "(x: number) => x"],
      ["g", "(x: number) => x"],
      ["h", ""]
    ])
    assert.isTrue(sourceModuleOf(text).declarations.get("h")?.isFunctionDeclaration)
  })

  it("splits a const whose type ends in > directly before =", () => {
    assert.deepStrictEqual(declaredIn("export const f: Array<number>=(a) => [a]\n"), [
      {
        name: "f",
        isFunctionDeclaration: false,
        type: "Array<number>",
        init: "(a) => [a]"
      }
    ])
    assert.deepStrictEqual(declaredIn("export const g: <A>(a: A) => Array<A>=(a) => [a]\n"), [
      {
        name: "g",
        isFunctionDeclaration: false,
        type: "<A>(a: A) => Array<A>",
        init: "(a) => [a]"
      }
    ])
  })
})

// The file an import path names among modules in memory, which all sit in one folder.
const pathInMemoryOf = (from: string) => (String.startsWith(from, "./") ? Option.some(from) : Option.none())

describe("exportedDeclarationOf", () => {
  // Modules in memory, each under the path that imports it from another.
  const files = new Map([
    [
      "./a.ts",
      'import { twice } from "./b.ts"\nconst helper = (text: string) => text\nexport { helper as renamed, twice }\nexport { loop } from "./c.ts"\nexport * from "./b.ts"\n'
    ],
    ["./b.ts", "export const twice = (n: number) => n * 2\nexport const limit = 10\n"],
    ["./c.ts", 'export { loop } from "./a.ts"\n']
  ])
  const sourceAt = (file: string) => sourceModuleOf(files.get(file) ?? "")
  const found = (name: string) =>
    Option.map(
      exportedDeclarationOf(
        (file) => sourceAt(file),
        (from) => pathInMemoryOf(from),
        "./a.ts",
        name
      ),
      ([declaration, file]) => [declaration.name, file]
    )

  it("follows a list to the file's own declaration, an import it passes on, and `export *`", () => {
    assert.deepStrictEqual(found("renamed"), Option.some(["helper", "./a.ts"]))
    assert.deepStrictEqual(found("twice"), Option.some(["twice", "./b.ts"]))
    assert.deepStrictEqual(found("limit"), Option.some(["limit", "./b.ts"]))
  })

  it("gives nothing for a name nobody declares, or for lists that pass it round in a cycle", () => {
    assert.isTrue(Option.isNone(found("missing")))
    assert.isTrue(Option.isNone(found("loop")))
  })

  it("visits each file once in a mutual export * cycle", () => {
    const cycle = new Map([
      ["./a.ts", 'export * from "./b.ts"\nexport * from "./c.ts"\n'],
      ["./b.ts", 'export * from "./a.ts"\nexport * from "./c.ts"\n'],
      ["./c.ts", 'export * from "./a.ts"\nexport * from "./b.ts"\n']
    ])
    let reads = 0
    const result = exportedDeclarationOf(
      (file) => {
        reads++
        return sourceModuleOf(cycle.get(file) ?? "")
      },
      (from) => pathInMemoryOf(from),
      "./a.ts",
      "missing"
    )
    assert.isTrue(Option.isNone(result))
    assert.strictEqual(reads, 3)
  })
})

describe("isFunctionExpression", () => {
  it("knows arrows, with type parameters that nest or a return type, and functions", () => {
    assert.isTrue(
      isFunctionExpression("<const T extends ReadonlyArray<string>>(...types: T): Input<T[number]> => ({})")
    )
    assert.isTrue(isFunctionExpression("<F extends (a: A) => B>(f: F) => f"))
    assert.isTrue(isFunctionExpression("async (a) => a"))
    assert.isTrue(isFunctionExpression("async(a) => a"))
    assert.isTrue(isFunctionExpression("async a => a"))
    assert.isTrue(isFunctionExpression("async <A>(a: A) => a"))
    assert.isTrue(isFunctionExpression("async function () {}"))
    assert.isTrue(isFunctionExpression("function* () {}"))
  })

  it("knows an arrow whose default parameters hold a bracket, a quote, division or a comparison", () => {
    assert.isTrue(isFunctionExpression("(pattern = /[(]/u) => pattern"))
    assert.isTrue(isFunctionExpression('(open = ")") => open'))
    assert.isTrue(isFunctionExpression("(n: number, positive = n > 0): boolean => positive"))
    assert.isTrue(isFunctionExpression("(a = b < c, d = [1]) => a"))
    assert.isTrue(isFunctionExpression("(x = f<number> / 2) => x / 2"))
    assert.isTrue(isFunctionExpression("(x = a++ / 2) => x / 2"))
    assert.isTrue(isFunctionExpression("(x = a-- / 2) => x / 2"))
  })

  it("does not take a parenthesized value or a call named async for an arrow", () => {
    assert.isFalse(isFunctionExpression("(a ?? b).pipe(f)"))
    assert.isFalse(isFunctionExpression("Schema.Struct({})"))
    assert.isFalse(isFunctionExpression("async(1)"))
    assert.isFalse(isFunctionExpression("async (1)"))
    assert.isFalse(isFunctionExpression("async<Foo>(1)"))
    assert.isFalse(isFunctionExpression("async"))
  })
})

describe("callOf", () => {
  it("gives the callee and the number of arguments of a single call, with type arguments or a trailing semicolon", () => {
    assert.deepStrictEqual(
      callOf("Schema.decodeUnknownResult(DecimalText.pipe(Schema.decodeTo(Schema.FiniteFromString)))"),
      Option.some([["Schema", "decodeUnknownResult"], 1] as const)
    )
    assert.deepStrictEqual(callOf("f(a, (b, c) => b, [d, e])"), Option.some([["f"], 3] as const))
    assert.deepStrictEqual(
      callOf("Schema.decodeUnknownSync<Foo>(Bar)"),
      Option.some([["Schema", "decodeUnknownSync"], 1] as const)
    )
    assert.deepStrictEqual(
      callOf("Schema.decodeUnknownSync<Foo<Array<string>>>(Bar);"),
      Option.some([["Schema", "decodeUnknownSync"], 1] as const)
    )
    assert.deepStrictEqual(callOf("f(a) ;"), Option.some([["f"], 1] as const))
  })

  it("counts arguments that hold a comparison, a regex literal or type arguments", () => {
    assert.deepStrictEqual(
      callOf('Schema.decodeUnknownResult(schema, { errors: a > b ? "all" : "first" })'),
      Option.some([["Schema", "decodeUnknownResult"], 2] as const)
    )
    assert.deepStrictEqual(callOf("f(/[(,]/u, g<A, B>(x))"), Option.some([["f"], 2] as const))
    assert.deepStrictEqual(callOf("dual(2, (self) => make(self)<A, B>(1))"), Option.some([["dual"], 2] as const))
  })

  it("reads a callee written over two lines", () => {
    assert.deepStrictEqual(
      callOf("Effect\n  .fnUntraced(function*() {})"),
      Option.some([["Effect", "fnUntraced"], 1] as const)
    )
  })

  it("gives nothing for a comparison, a call followed by more, or one with a spread argument", () => {
    assert.isTrue(Option.isNone(callOf("f(a).pipe(g)")))
    assert.isTrue(Option.isNone(callOf("f(...args)")))
    assert.isTrue(Option.isNone(callOf("a < (b)")))
    assert.isTrue(Option.isNone(callOf("f(a) > 0")))
  })
})

describe("taggedOfInit", () => {
  it("reads tagged unions and enums with or without a trailing semicolon", () => {
    assert.deepStrictEqual(
      taggedOfInit('Schema.Union([A, B]).pipe(Schema.toTaggedUnion("_tag"));'),
      Option.some("TaggedUnion")
    )
    assert.deepStrictEqual(taggedOfInit("Schema.TaggedUnion({ A: {} }) ;"), Option.some("TaggedUnion"))
    assert.deepStrictEqual(taggedOfInit("Data.taggedEnum<Step>();"), Option.some("TaggedEnum"))
    assert.isTrue(Option.isNone(taggedOfInit("Schema.Struct({})")))
  })
})
