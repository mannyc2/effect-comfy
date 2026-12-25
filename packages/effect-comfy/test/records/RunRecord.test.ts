/**
 * Records of every version of the format still read. A version's sample is
 * never edited, since people keep records that an older version wrote: a new
 * version gets a sample of its own beside it.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { DateTime, Effect, FileSystem, Path, Schema, Struct } from "effect"
import { RunRecord } from "../../src/records/index.ts"

const sample = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    return yield* fs.readFileString(yield* path.fromFileUrl(new URL(`../fixtures/records/${name}`, import.meta.url)))
  })

const parse = Schema.decodeEffect(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))
const print = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

const reasonFor = (text: string) => Effect.map(Effect.flip(RunRecord.decode(text)), ({ reason }) => reason)

layer(NodeServices.layer)("a stored record", (it) => {
  it.effect("of version 1 is read whole", () =>
    Effect.gen(function* () {
      const text = yield* sample("v1.json")
      const record = yield* RunRecord.decode(text)
      assert.deepStrictEqual(yield* parse(yield* RunRecord.encode(record)), yield* parse(text))
      // The sample has every field, so that one renamed or removed shows here.
      assert.sameMembers<string>(Struct.keys(record), Struct.keys(RunRecord.RunRecord.fields))
      assert.strictEqual(RunRecord.statusOf(record, DateTime.makeUnsafe(0)), "failed")
    })
  )

  it.effect("is read by a version that does not know its new fields", () =>
    Effect.gen(function* () {
      const known = yield* parse(yield* sample("v1.json"))
      const record = yield* RunRecord.decode(yield* print({ ...known, somethingNew: { a: 1 } }))
      assert.deepStrictEqual(record, yield* RunRecord.decode(yield* print(known)))
    })
  )

  it.effect("of a later version, or that is none, is told apart", () =>
    Effect.gen(function* () {
      const known = yield* parse(yield* sample("v1.json"))
      assert.strictEqual(yield* reasonFor(yield* print({ ...known, version: 2 })), "newer")
      assert.strictEqual(yield* reasonFor(yield* print({ ...known, turns: "many" })), "damaged")
      assert.strictEqual(yield* reasonFor("{}"), "damaged")
      assert.strictEqual(yield* reasonFor(""), "damaged")
    })
  )
})
