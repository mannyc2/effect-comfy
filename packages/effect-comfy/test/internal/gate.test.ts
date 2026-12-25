import { assert, describe, it } from "@effect/vitest"
import { Deferred, Effect, Fiber, Ref } from "effect"
import { makeGate } from "../../src/internal/gate.ts"

describe("makeGate", () => {
  it.effect("holds a call for a key while another has it, and no call for another key", () =>
    Effect.gen(function* () {
      const gate = yield* makeGate<string>()
      const order = yield* Ref.make<ReadonlyArray<string>>([])
      const enter = (key: string, name: string) =>
        Effect.scoped(
          Effect.andThen(
            gate(key),
            Ref.update(order, (names) => [...names, name])
          )
        )
      const open = yield* gate("a")
      const waiting = yield* Effect.forkScoped(enter("a", "second"), { startImmediately: true })
      yield* enter("b", "other key")
      yield* Ref.update(order, (names) => [...names, "first opens"])
      yield* open
      yield* Fiber.join(waiting)
      assert.deepStrictEqual(yield* Ref.get(order), ["other key", "first opens", "second"])
    }).pipe(Effect.scoped)
  )

  it.effect("lets a call that waits be interrupted, and the next one through after it", () =>
    Effect.gen(function* () {
      const gate = yield* makeGate<string>()
      const open = yield* gate("a")
      const stopped = yield* Effect.forkScoped(Effect.scoped(gate("a")), { startImmediately: true })
      const next = yield* Effect.forkScoped(Effect.scoped(Effect.asVoid(gate("a"))), { startImmediately: true })
      // Ends while the first call still has the key.
      yield* Fiber.interrupt(stopped)
      yield* open
      yield* Fiber.join(next)
    }).pipe(Effect.scoped)
  )

  it.effect("goes ahead without the key once the work is settled", () =>
    Effect.gen(function* () {
      const gate = yield* makeGate<string>()
      const settled = yield* Ref.make(false)
      const open = yield* gate("a", Ref.get(settled))
      const entered = yield* Deferred.make<void>()
      yield* Effect.forkScoped(
        Effect.scoped(Effect.andThen(gate("a", Ref.get(settled)), Deferred.succeed(entered, undefined))),
        { startImmediately: true }
      )
      assert.isFalse(yield* Deferred.isDone(entered))
      yield* Ref.set(settled, true)
      yield* open
      yield* Deferred.await(entered)
      // It took no key, so it holds up nobody.
      yield* Effect.asVoid(gate("a"))
    }).pipe(Effect.scoped)
  )
})
