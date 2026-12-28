/** What the text of a stored record is read as, by this version and for one it does not know. */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, FileSystem, Path, Schema, Struct } from "effect"
import { RunRecord } from "../../src/records/index.ts"

const parse = Schema.decodeEffect(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))
const print = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

/**
 * People keep the records an older version wrote, so a sample is never edited:
 * a new version gets one of its own beside it, and so does a new field.
 */
const sample = (name: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const file = yield* path.fromFileUrl(new URL(`../fixtures/records/${name}`, import.meta.url))
    return yield* (yield* FileSystem.FileSystem).readFileString(file)
  })

// Version 1 has `outputs`, `found`, `began` and `server.answered` since 0.0.13, and `inside` since 0.0.14.
const samples = ["v1.json", "v1-outputs.json", "v1-found.json", "v1-began.json", "v1-answered.json", "v1-inside.json"]

layer(NodeServices.layer)("a stored record", (it) => {
  it.effect("of version 1 is read whole", () =>
    Effect.gen(function* () {
      const fields = yield* Effect.forEach(samples, (name) =>
        Effect.gen(function* () {
          const text = yield* sample(name)
          const record = yield* RunRecord.decode(text)
          assert.deepStrictEqual(yield* parse(yield* RunRecord.encode(record)), yield* parse(text))
          return Struct.keys(record)
        })
      )
      // The samples have every field, so that one renamed or removed shows here.
      assert.sameMembers<string>(Array.dedupe(Array.flatten(fields)), Struct.keys(RunRecord.RunRecord.fields))
    })
  )

  it.effect("is read by a version that does not know one of its fields", () =>
    Effect.gen(function* () {
      const text = yield* sample("v1.json")
      const later = yield* print({ ...(yield* parse(text)), somethingNew: { a: 1 } })
      assert.deepStrictEqual(yield* RunRecord.decode(later), yield* RunRecord.decode(text))
    })
  )

  it.effect.each<readonly [text: string, reason: RunRecord.UnreadableRecord["reason"], says: string]>([
    ['{"version":2,"runs":[]}', "newer", "Update to read it"],
    ['{"version":1,"id":"2026', "damaged", "damaged"],
    ['{"version":1,"id":"20260314-150926535-5f0c1a"}', "damaged", "damaged"],
    ["{}", "damaged", "damaged"],
    ["", "damaged", "damaged"]
  ])("that is %s cannot be read, since it is %s", ([text, reason, says]) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(RunRecord.decode(text))
      assert.strictEqual(error.reason, reason)
      assert.include(error.message, says)
    })
  )
})
