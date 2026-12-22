import { assert, describe, it } from "@effect/vitest"
import { Array, Cause, Effect, Exit, Fiber, Latch, Ref, Stream } from "effect"
import { openStream } from "../../../src/pool/internal/circuit.ts"

// A stream that records how the scope it was opened in ended, as a run does
// to tell a caller that went away from one that stopped it.
const recording = <A, E>(ended: Ref.Ref<ReadonlyArray<Exit.Exit<unknown, unknown>>>, stream: Stream.Stream<A, E>) =>
  Stream.unwrap(
    Effect.as(
      Effect.addFinalizer((exit) => Ref.update(ended, (exits) => [...exits, exit])),
      stream
    )
  )

const endings = Ref.make<ReadonlyArray<Exit.Exit<unknown, unknown>>>([])

describe("openStream", () => {
  it.effect("closes the stream's scope as interrupted when its reader is", () =>
    Effect.gen(function* () {
      const ended = yield* endings
      const reading = yield* Latch.make(false)
      const reader = yield* Effect.forkChild(
        Effect.scoped(
          Effect.gen(function* () {
            const opened = yield* openStream(
              yield* Effect.scope,
              recording(ended, Stream.concat(Stream.make(1), Stream.never))
            )
            yield* Stream.runForEach(opened.stream, () => reading.open)
          })
        )
      )
      yield* reading.await
      yield* Fiber.interrupt(reader)
      const exits = yield* Ref.get(ended)
      assert.strictEqual(exits.length, 1)
      assert.isTrue(Array.every(exits, (exit) => Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)))
    })
  )

  it.effect("closes the stream's scope as interrupted when it is before the first chunk", () =>
    Effect.gen(function* () {
      const ended = yield* endings
      const opening = yield* Latch.make(false)
      const reader = yield* Effect.forkChild(
        Effect.scoped(
          Effect.gen(function* () {
            yield* openStream(
              yield* Effect.scope,
              recording(ended, Stream.fromEffect(Effect.andThen(opening.open, Effect.never)))
            )
          })
        )
      )
      yield* opening.await
      yield* Fiber.interrupt(reader)
      const exits = yield* Ref.get(ended)
      assert.strictEqual(exits.length, 1)
      assert.isTrue(Array.every(exits, (exit) => Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)))
    })
  )

  it.effect("closes the stream's scope with its failure, or with success when it is read whole", () =>
    Effect.gen(function* () {
      const ended = yield* endings
      const read = <E>(stream: Stream.Stream<number, E>) =>
        Effect.scoped(
          Effect.gen(function* () {
            const opened = yield* openStream(yield* Effect.scope, recording(ended, stream))
            yield* Stream.runDrain(opened.stream)
          })
        )
      yield* read(Stream.make(1, 2))
      yield* Effect.flip(read(Stream.concat(Stream.make(1), Stream.fail("late"))))
      yield* Effect.flip(read(Stream.fail("early")))
      assert.deepStrictEqual(yield* Ref.get(ended), [Exit.void, Exit.fail("late"), Exit.fail("early")])
    })
  )
})
