import { NodeFileSystem } from "@effect/platform-node"
import { assert, describe, it, layer } from "@effect/vitest"
import { Array, Effect, FileSystem, Order, Predicate, Record, Schema, String } from "effect"
import { Rpc } from "effect/rpc"
import { mishaps } from "../../scripts/reference/mishaps.ts"
import { withoutSubject } from "../../scripts/reference/subjects.ts"
import { wantNone } from "../../scripts/reference/unlisted.ts"
import { entryPoints } from "../../scripts/reference/values.ts"

const exportsIn = (module: object) => Record.toEntries<string, unknown>({ ...module })

/** Everything that a module of the library exports, by its name there. */
const exported = Array.flatMap(Record.values(entryPoints), (entryPoint) =>
  Array.flatMap(exportsIn(entryPoint), ([module, value]) =>
    Predicate.isObject(value)
      ? Array.map(exportsIn(value), ([name, each]) => ({ called: `${module}.${name}`, name, each }))
      : []
  )
)

const isError = (value: unknown) =>
  Predicate.isFunction(value) && Schema.isSchema(value) && value.prototype instanceof Error

const manifest = `${import.meta.dirname}/../../../../packages/effect-comfy/package.json`
const Manifest = Schema.fromJsonString(Schema.Struct({ exports: Schema.Record(Schema.String, Schema.Unknown) }))

layer(NodeFileSystem.layer)("the published package", (test) => {
  test.effect("has every entry point in the reference", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { exports } = yield* Schema.decodeEffect(Manifest)(yield* fs.readFileString(manifest))
      const published = Array.flatMap(Record.toEntries(exports), ([path, target]) =>
        // One without types isn't.
        Predicate.hasProperty(target, "types") ? [path === "." ? "client" : String.replace(path, "./", "")] : []
      )
      assert.deepStrictEqual(Array.sort(Record.keys(entryPoints), Order.String), Array.sort(published, Order.String))
    })
  )
})

describe("the reference", () => {
  it("has every error of the library once on their page", () => {
    const placed = Array.flatMap(mishaps, ({ errors }) => errors)
    // One that a second module passes on is the first one's.
    const errors = Array.dedupeWith(
      Array.filter(exported, ({ each }) => isError(each)),
      (one: { readonly each: unknown }, other: { readonly each: unknown }) => one.each === other.each
    )
    assert.isAbove(errors.length, 50)
    assert.deepStrictEqual(
      Array.sort(placed, Order.String),
      Array.sort(
        Array.map(errors, ({ called }) => called),
        Order.String
      )
    )
  })

  it("has every procedure under what it is about", () => {
    const procedures = Array.flatMap(exported, ({ each, name }) => (Rpc.isRpc(each) ? [name] : []))
    assert.isAbove(procedures.length, 50)
    assert.deepStrictEqual(withoutSubject(procedures), [])
    assert.deepStrictEqual(withoutSubject(["Run", "SomethingNew"]), ["SomethingNew"])
  })

  it.effect("isn't built when it would leave something out, and says where that belongs", () =>
    Effect.gen(function* () {
      yield* wantNone([], "a list")
      const { message } = yield* Effect.flip(wantNone(["SomethingNew"], "`subjects` in subjects.ts"))
      assert.include(message, "SomethingNew")
      assert.include(message, "`subjects` in subjects.ts")
    })
  )
})
