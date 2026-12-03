import { Array, Option, String } from "effect"
import { assert, describe, it } from "vitest"
import { callOf, exportedDeclarationOf, isFunctionExpression, sourceModuleOf } from "./sources.ts"

// What a file's source exports under each name, as the module it comes from and its name there.
const exportsIn = (text: string): Array<readonly [string, readonly [from: string, name: string]]> => [
  ...sourceModuleOf(text).exports
]

// The value of each top-level declaration of a file's source, by name.
const initsIn = (text: string): Array<readonly [name: string, init: string]> =>
  Array.map([...sourceModuleOf(text).declarations.values()], ({ name, init }) => [name, init] as const)

describe("sourceModuleOf", () => {
  it("splits a const's type from its value at the assignment, not at an arrow", () => {
    const declared = sourceModuleOf("export const f: <A>(a: A) => Array<A> = (a) => [a]\n").declarations.get("f")
    assert.deepStrictEqual(declared, {
      name: "f",
      isFunctionDeclaration: false,
      type: "<A>(a: A) => Array<A>",
      init: "(a) => [a]"
    })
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
      Array.map([...sourceModuleOf(text).declarations.values()], ({ name, init, isFunctionDeclaration }) => [
        name,
        init,
        isFunctionDeclaration
      ]),
      [
        ["Shape", 'Schema.Union([Circle, Square]).pipe(\n  \n  Schema.toTaggedUnion("_tag")\n)', false],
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
    assert.isTrue(isFunctionExpression(sourceModuleOf(text).declarations.get("f")?.init ?? ""))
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
})

// The file an import path names among modules in memory, which all sit in one folder.
const pathInMemoryOf = (from: string) => (String.startsWith("./")(from) ? Option.some(from) : Option.none())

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
})

describe("isFunctionExpression", () => {
  it("knows arrows, with type parameters that nest or a return type, and functions", () => {
    assert.isTrue(
      isFunctionExpression("<const T extends ReadonlyArray<string>>(...types: T): Input<T[number]> => ({})")
    )
    assert.isTrue(isFunctionExpression("<F extends (a: A) => B>(f: F) => f"))
    assert.isTrue(isFunctionExpression("async (a) => a"))
    assert.isTrue(isFunctionExpression("function* () {}"))
  })

  it("knows an arrow whose default parameters hold a bracket, a quote or a comparison", () => {
    assert.isTrue(isFunctionExpression("(pattern = /[(]/u) => pattern"))
    assert.isTrue(isFunctionExpression('(open = ")") => open'))
    assert.isTrue(isFunctionExpression("(n: number, positive = n > 0): boolean => positive"))
    assert.isTrue(isFunctionExpression("(a = b < c, d = [1]) => a"))
  })

  it("does not take a parenthesized value for an arrow", () => {
    assert.isFalse(isFunctionExpression("(a ?? b).pipe(f)"))
    assert.isFalse(isFunctionExpression("Schema.Struct({})"))
  })
})

describe("callOf", () => {
  it("gives the callee and the number of arguments of a single call", () => {
    assert.deepStrictEqual(
      callOf("Schema.decodeUnknownResult(DecimalText.pipe(Schema.decodeTo(Schema.FiniteFromString)))"),
      Option.some([["Schema", "decodeUnknownResult"], 1] as const)
    )
    assert.deepStrictEqual(callOf("f(a, (b, c) => b, [d, e])"), Option.some([["f"], 3] as const))
  })

  it("counts arguments that hold a comparison, a regex literal or type arguments", () => {
    assert.deepStrictEqual(
      callOf('Schema.decodeUnknownResult(schema, { errors: a > b ? "all" : "first" })'),
      Option.some([["Schema", "decodeUnknownResult"], 2] as const)
    )
    assert.deepStrictEqual(callOf("f(/[(,]/u, g<A, B>(x))"), Option.some([["f"], 2] as const))
  })

  it("gives nothing for a call followed by more, or with a spread argument", () => {
    assert.isTrue(Option.isNone(callOf("f(a).pipe(g)")))
    assert.isTrue(Option.isNone(callOf("f(...args)")))
  })
})
