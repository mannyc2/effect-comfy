import { assert, describe, it } from "@effect/vitest"
import { Array, Predicate } from "effect"
import { type Declaration, type Signature, givesFunction, moduleOf } from "./declarations.ts"

// A `.d.ts` file as tsc writes one, with each form of declaration the reader knows.
const dts = `import * as Parser from "./Parser.ts";
import { type Kind, decode as decodeWith } from "./Decode.ts";
/**
 * A comment that reads like code: export declare const fake: (a: string) => (b: string) => string;
 */
export declare const map: {
    /**
     * Data-last, with a JSDoc of its own: (self) => B;
     */
    <A, B>(f: (a: A) => B): <E>(self: Box<A, E>) => Box<B, E>;
    <A, E, B>(self: Box<A, E>, f: (a: A) => B): Box<B, E>;
};
export declare const replace: (search: string | RegExp, value: string) => (self: string) => string;
export declare const set: (<A>(value: A) => (self: Ref<A>) => void) & (<A>(self: Ref<A>, value: A) => void);
export declare const catchTag: {
    <K extends string, A = never>(tag: K, f: (e: { readonly _tag: K }) => A, orElse?: (() => A) | undefined): (self: Box<A>) => Box<A>;
    <A, K extends string>(self: Box<A>, tag: K, f: (e: { readonly _tag: K }) => A, orElse?: (() => A) | undefined): Box<A>;
};
export declare function decodeSync<S>(schema: S, options?: Options): (input: unknown) => S;
export declare function concat(...parts: ReadonlyArray<string>): string;
export declare function method(this: Box<string>, separator: ";"): string;
export declare const quoted: (separator: "//" | "/*" | ")") => (self: string) => Array<string>;
export declare const value: Box<number>;
export declare const isBox: (u: unknown) => boolean, make: (n: number) => (s: string) => Box<string>;
export declare const traced: Traced & { readonly name: string };
export declare const is: typeof Parser.is;
export declare const decode: typeof decodeWith;
declare const let_: <A>(name: string) => (self: Box<A>) => Box<A>;
export { let_ as let };
export * as Nested from "./Nested.ts";
export { pipe, flow as compose } from "./Function.ts";
export * from "./More.ts";
`

const module = moduleOf(dts)

// What `name` declares, as a plain value to compare.
const declared = (name: string): Declaration | undefined => module.declarations.get(name)

// The argument counts, of 0 to 4, at which a call of `name` gives back a function.
const curriedAt = (name: string): Array<number> => {
  const found = declared(name)
  const signatures = Predicate.isTagged(found, "Function") ? found.signatures : []
  return Array.filter([0, 1, 2, 3, 4], (count) => givesFunction(signatures, count))
}

// The fewest and most arguments each signature of `name` takes.
const argumentsTaken = (name: string): Array<readonly [min: number, max: number]> => {
  const found = declared(name)
  return Predicate.isTagged(found, "Function")
    ? Array.map(found.signatures, (s) => [s.minArguments, s.maxArguments] as const)
    : []
}

describe("moduleOf", () => {
  it("reads a dual's overloads: data-last with one argument fewer gives back a function", () => {
    assert.deepStrictEqual(curriedAt("map"), [1])
    assert.deepStrictEqual(curriedAt("set"), [1])
  })

  it("reads an arrow const and an overloaded function declaration", () => {
    assert.deepStrictEqual(curriedAt("replace"), [2])
    assert.deepStrictEqual(curriedAt("decodeSync"), [1, 2])
    assert.deepStrictEqual(curriedAt("concat"), [])
  })

  it("reads each const of a statement that declares several", () => {
    assert.deepStrictEqual(argumentsTaken("isBox"), [[1, 1]])
    assert.deepStrictEqual(curriedAt("make"), [1])
  })

  it("counts optional, rest and this parameters as a caller passes them", () => {
    assert.deepStrictEqual(argumentsTaken("decodeSync"), [[1, 2]])
    assert.deepStrictEqual(argumentsTaken("concat"), [[0, Infinity]])
    assert.deepStrictEqual(argumentsTaken("method"), [[1, 1]])
  })

  it("leaves alone a count that both forms take", () => {
    // Data-last takes 2 or 3 (with orElse), data-first 3 or 4.
    assert.deepStrictEqual(curriedAt("catchTag"), [2])
  })

  it("reads past brackets in strings and declarations in comments", () => {
    assert.deepStrictEqual(curriedAt("quoted"), [1])
    assert.strictEqual(declared("fake"), undefined)
  })

  it("gives no signatures to a value or a named type", () => {
    assert.deepStrictEqual(declared("value"), { _tag: "Function", signatures: [] })
    assert.deepStrictEqual(declared("traced"), { _tag: "Function", signatures: [] })
  })

  it("follows typeof, local and re-exported names to where they are declared", () => {
    assert.deepStrictEqual(declared("is"), { _tag: "Alias", from: "./Parser.ts", path: ["is"] })
    assert.deepStrictEqual(declared("decode"), { _tag: "Alias", from: "./Decode.ts", path: ["decode"] })
    assert.deepStrictEqual(declared("let"), { _tag: "Alias", from: "", path: ["let_"] })
    assert.deepStrictEqual(curriedAt("let_"), [1])
    assert.deepStrictEqual(declared("Nested"), { _tag: "Namespace", from: "./Nested.ts" })
    assert.deepStrictEqual(declared("compose"), { _tag: "Alias", from: "./Function.ts", path: ["flow"] })
    assert.deepStrictEqual(module.reexports, ["./More.ts"])
  })
})

// The signatures of a const declared with `type`.
const signaturesOfType = (type: string): ReadonlyArray<Signature> => {
  const found = moduleOf(`export declare const value: ${type};`).declarations.get("value")
  return Predicate.isTagged(found, "Function") ? found.signatures : []
}

describe("signaturesOfType", () => {
  it("reads multi-line object call-signature types without semicolons", () => {
    const dual = signaturesOfType(
      "{\n  <A, B>(f: (a: A) => B): (self: Box<A>) => Box<B>\n  <A, B>(self: Box<A>, f: (a: A) => B): Box<B>\n}"
    )
    assert.deepStrictEqual(dual, [
      { minArguments: 1, maxArguments: 1, returnsFunction: true, selfFirst: false },
      { minArguments: 2, maxArguments: 2, returnsFunction: false, selfFirst: true }
    ])
    const tagged = signaturesOfType('{\n  readonly tag: "fn"\n  (x: string): number\n}')
    assert.deepStrictEqual(tagged, [{ minArguments: 1, maxArguments: 1, returnsFunction: false, selfFirst: false }])
    const wrapped = signaturesOfType(
      "{\n  <A>(f: (a: A) => A):\n    (self: Box<A>) => Box<A>\n  <A>(self: Box<A>, f: (a: A) => A): Box<A>\n}"
    )
    assert.deepStrictEqual(wrapped, [
      { minArguments: 1, maxArguments: 1, returnsFunction: true, selfFirst: false },
      { minArguments: 2, maxArguments: 2, returnsFunction: false, selfFirst: true }
    ])
  })
})
