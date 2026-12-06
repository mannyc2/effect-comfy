import { assert, layer } from "@effect/vitest"
import { Array, Cause, Context, DateTime, Effect, Exit, Layer, Option, Ref } from "effect"
import { TestClock } from "effect/testing"
import { ComfyConnection, ComfySchema } from "../../src/index.ts"
import { HostSchema, PromptDirectory } from "../../src/host/index.ts"

const gpu0 = HostSchema.BackendId.make("gpu-0")
const gpu1 = HostSchema.BackendId.make("gpu-1")

layer(Layer.empty)("PromptDirectory.layerMemory", (it) => {
  it.effect("dies with InvalidOption on invalid capacity or ttl", () =>
    Effect.gen(function* () {
      const badCases = [
        PromptDirectory.layerMemory({ capacity: 0 }),
        PromptDirectory.layerMemory({ capacity: -5 }),
        PromptDirectory.layerMemory({ artifactCapacity: 0 }),
        PromptDirectory.layerMemory({ ttl: "0 seconds" }),
        PromptDirectory.layerMemory({ ttl: Number.POSITIVE_INFINITY })
      ]
      for (const bad of badCases) {
        const exit = yield* Effect.exit(Layer.build(bad))
        assert.isTrue(Exit.isFailure(exit) && Cause.hasDies(exit.cause))
        if (Exit.isFailure(exit)) {
          assert.instanceOf(Cause.squash(exit.cause), ComfyConnection.InvalidOption)
        }
      }
    }).pipe(Effect.scoped)
  )

  it.effect("atomically reserves a promptId once across concurrent retries", () =>
    Effect.gen(function* () {
      const dirCtx = yield* Layer.build(PromptDirectory.layerMemory())
      const directory = Context.get(dirCtx, PromptDirectory.PromptDirectory)
      const promptId = yield* ComfySchema.randomPromptId
      const choices = yield* Ref.make(0)

      const choose = Effect.map(
        Ref.updateAndGet(choices, (n) => n + 1),
        (n) => (n === 1 ? gpu0 : gpu1)
      )

      const results = yield* Effect.forEach(Array.range(1, 16), () => directory.getOrReserve(promptId, choose), {
        concurrency: 16
      })

      // Exactly one fiber reserved it; the other 15 observed existing === true, all agreeing on gpu-0.
      assert.strictEqual(yield* Ref.get(choices), 1)
      assert.strictEqual(Array.filter(results, (r) => !r.existing).length, 1)
      assert.strictEqual(Array.filter(results, (r) => r.existing).length, 15)
      assert.isTrue(Array.every(results, (r) => r.backendId === gpu0))

      const stored = yield* directory.get(promptId)
      assert.isTrue(Option.isSome(stored))
      if (Option.isSome(stored)) {
        assert.strictEqual(stored.value.backendId, gpu0)
        assert.isTrue(stored.value.uncertain)
      }
    }).pipe(Effect.scoped)
  )

  it.effect("release only clears matching uncertain reservations, never confirmed ones", () =>
    Effect.gen(function* () {
      const dirCtx = yield* Layer.build(PromptDirectory.layerMemory())
      const directory = Context.get(dirCtx, PromptDirectory.PromptDirectory)
      const promptId = yield* ComfySchema.randomPromptId

      yield* directory.getOrReserve(promptId, Effect.succeed(gpu0))
      // Wrong backend does not release.
      yield* directory.release(promptId, gpu1)
      assert.isTrue(Option.isSome(yield* directory.get(promptId)))

      // Matching uncertain backend releases.
      yield* directory.release(promptId, gpu0)
      assert.isTrue(Option.isNone(yield* directory.get(promptId)))

      // Confirmed ownership (uncertain: false) is never cleared by release.
      const recordedAt = yield* DateTime.now
      yield* directory.set(promptId, { backendId: gpu0, uncertain: false, recordedAt })
      yield* directory.release(promptId, gpu0)
      const stillThere = yield* directory.get(promptId)
      assert.isTrue(Option.isSome(stillThere))
      if (Option.isSome(stillThere)) {
        assert.strictEqual(stillThere.value.backendId, gpu0)
        assert.isFalse(stillThere.value.uncertain)
      }

      // evict clears confirmed ownership only for the matching backend.
      yield* directory.evict(promptId, gpu1)
      assert.isTrue(Option.isSome(yield* directory.get(promptId)))
      yield* directory.evict(promptId, gpu0)
      assert.isTrue(Option.isNone(yield* directory.get(promptId)))
    }).pipe(Effect.scoped)
  )

  it.effect("expires prompt and artifact entries after ttl using TestClock", () =>
    Effect.gen(function* () {
      const dirCtx = yield* Layer.build(PromptDirectory.layerMemory({ ttl: "10 seconds" }))
      const directory = Context.get(dirCtx, PromptDirectory.PromptDirectory)
      const promptId = yield* ComfySchema.randomPromptId
      const ref: ComfySchema.ImageRef = { filename: "out.png", subfolder: "", type: "output" }

      yield* directory.getOrReserve(promptId, Effect.succeed(gpu0))
      yield* directory.recordArtifact(ref, gpu1)
      assert.isTrue(Option.isSome(yield* directory.get(promptId)))
      assert.deepStrictEqual(yield* directory.locateArtifact(ref), Option.some(gpu1))

      yield* TestClock.adjust("11 seconds")
      assert.isTrue(Option.isNone(yield* directory.get(promptId)))
      assert.isTrue(Option.isNone(yield* directory.locateArtifact(ref)))
    }).pipe(Effect.scoped)
  )

  it.effect("evicts oldest entries when capacity is exceeded and isolates artifact keys", () =>
    Effect.gen(function* () {
      const dirCtx = yield* Layer.build(PromptDirectory.layerMemory({ capacity: 2, artifactCapacity: 2 }))
      const directory = Context.get(dirCtx, PromptDirectory.PromptDirectory)
      const p1 = yield* ComfySchema.randomPromptId
      const p2 = yield* ComfySchema.randomPromptId
      const p3 = yield* ComfySchema.randomPromptId
      const now = yield* DateTime.now

      yield* directory.set(p1, { backendId: gpu0, uncertain: false, recordedAt: now })
      yield* directory.set(p2, { backendId: gpu1, uncertain: false, recordedAt: now })
      // Updating p1 refreshes its seq so p2 becomes the oldest entry.
      yield* directory.set(p1, { backendId: gpu0, uncertain: false, recordedAt: now })
      yield* directory.set(p3, { backendId: gpu1, uncertain: false, recordedAt: now })

      assert.isTrue(Option.isSome(yield* directory.get(p1)))
      assert.isTrue(Option.isNone(yield* directory.get(p2)))
      assert.isTrue(Option.isSome(yield* directory.get(p3)))

      const inputRef: ComfySchema.ImageRef = { filename: "same.png", subfolder: "", type: "input" }
      const outputRef: ComfySchema.ImageRef = { filename: "same.png", subfolder: "", type: "output" }
      yield* directory.recordArtifact(inputRef, gpu0)
      yield* directory.recordArtifact(outputRef, gpu1)
      assert.deepStrictEqual(yield* directory.locateArtifact(inputRef), Option.some(gpu0))
      assert.deepStrictEqual(yield* directory.locateArtifact(outputRef), Option.some(gpu1))
    }).pipe(Effect.scoped)
  )
})
