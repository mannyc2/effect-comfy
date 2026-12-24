import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema, Stream } from "effect"
import { ComfySchema, QueueState } from "../src/index.ts"

const p1 = ComfySchema.PromptId.make("00000000-0000-4000-8000-000000000001")
const p2 = ComfySchema.PromptId.make("00000000-0000-4000-8000-000000000002")
const p3 = ComfySchema.PromptId.make("00000000-0000-4000-8000-000000000003")

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.toCodecJson(QueueState.QueueState)))
const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.toCodecJson(QueueState.QueueState)))

describe("QueueState", () => {
  it("builds a snapshot from a Queue and supports optimistic removals", () => {
    const snapshot = QueueState.fromQueue({
      running: [{ promptId: p1, queueNumber: 0 }],
      pending: [
        { promptId: p2, queueNumber: 1 },
        { promptId: p3, queueNumber: 2 }
      ]
    })
    assert.strictEqual(snapshot.remaining, 3)

    // Removing a running prompt id leaves running untouched.
    const removed = QueueState.withoutQueued(snapshot, [p1, p2])
    assert.deepStrictEqual(removed.running, [{ promptId: p1, queueNumber: 0 }])
    assert.deepStrictEqual(removed.pending, [{ promptId: p3, queueNumber: 2 }])
    assert.strictEqual(removed.remaining, 2)

    const cleared = QueueState.clearPending(snapshot)
    assert.deepStrictEqual(cleared.running, [{ promptId: p1, queueNumber: 0 }])
    assert.deepStrictEqual(cleared.pending, [])
    assert.strictEqual(cleared.remaining, 1)
  })

  it.effect("maps a Queue stream and round-trips through JSON", () =>
    Effect.gen(function* () {
      const states = yield* Stream.runCollect(
        QueueState.fromStream(
          Stream.make(
            { running: [], pending: [] },
            { running: [{ promptId: p1, queueNumber: 0 }], pending: [{ promptId: p2, queueNumber: 1 }] }
          )
        )
      )
      assert.strictEqual(states.length, 2)
      assert.strictEqual(states[0]?.remaining, 0)
      assert.strictEqual(states[1]?.remaining, 2)
      const last = states[1]
      assert.isDefined(last)
      const restored = yield* decodeJson(yield* encodeJson(last))
      assert.deepStrictEqual(restored, last)
    })
  )
})
