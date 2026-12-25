import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, FileSystem, Option, Record, Schema } from "effect"
import { ValueInfo } from "../../src/session/index.ts"
import { Collected, Descriptions, Opened, Refusal, toValueInfo } from "../../src/session/internal/wire.ts"

// What effect-comfy-bridge 0.1.0 answered in a clean ComfyUI 0.48.0, with the
// nodes of its own tests and a made-up key. When the protocol changes, ask it
// again.
const Answers = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Struct({ status: Schema.Finite, body: Schema.Unknown }))
)

const answer = Effect.fnUntraced(function* (name: string) {
  const fs = yield* FileSystem.FileSystem
  const url = new URL("./bridge-answers.json", import.meta.url)
  const answers = yield* Schema.decodeEffect(Answers)(yield* fs.readFileString(url.pathname))
  return (yield* Effect.fromOption(Record.get(answers, name))).body
})

const described = (name: string) =>
  answer(name).pipe(
    Effect.flatMap((body) => Schema.decodeUnknownEffect(Descriptions)(body)),
    Effect.map((found) => toValueInfo(found))
  )

const { cases, guards } = ValueInfo.ValueInfo

layer(NodeServices.layer)("what the real add-on answers", (it) => {
  it.effect("opens a session, and says what a step gave", () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* Schema.decodeUnknownEffect(Opened)(yield* answer("opened"))).lease, 60)
      const { values, ...step } = yield* Schema.decodeUnknownEffect(Collected)(yield* answer("collected"))
      assert.deepStrictEqual(step, { arrived: true, finished: true, closed: false })
      assert.deepStrictEqual(Option.getOrThrow(Record.get(values, "large.0")).items, [
        { kind: "integer", integer: 2n ** 60n }
      ])
      assert.strictEqual(Option.getOrThrow(Record.get(values, "list.0")).items.length, 3)
      assert.isFalse(Record.has(values, "blocked.0"))
      const never = yield* Schema.decodeUnknownEffect(Collected)(yield* answer("never sent"))
      assert.deepStrictEqual(never, { arrived: false, finished: false, closed: false, values: {} })
    })
  )

  it.effect("says what values are", () =>
    Effect.gen(function* () {
      const latent = yield* described("latent")
      assert.isTrue(guards.Object(latent) && ValueInfo.hasNaN(latent))
      assert.deepStrictEqual(ValueInfo.tensors(yield* described("image"))[0]?.shape, [1, 8, 16, 3])
      const list = yield* described("list")
      assert.isTrue(guards.Several(list) && list.items.length === 3)
      assert.deepStrictEqual(yield* described("float"), cases.Number.make({ value: 0.25 }))
    })
  )

  it.effect("refuses with a reason", () =>
    Effect.gen(function* () {
      const refusals = yield* Effect.forEach(["unknown value", "unknown session", "wrong protocol"], (name) =>
        Effect.flatMap(answer(name), (body) => Schema.decodeUnknownEffect(Refusal)(body))
      )
      assert.deepStrictEqual(
        Array.map(refusals, ({ error }) => [error.type, error.version, error.protocol]),
        [
          ["unknown_value", undefined, undefined],
          ["unknown_session", undefined, undefined],
          ["wrong_protocol", "0.1.0", 1]
        ]
      )
    })
  )
})
