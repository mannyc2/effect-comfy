import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Cause,
  Clock,
  Context,
  DateTime,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Ref,
  Schema,
  Scope,
  String
} from "effect"
import { KeyValueStore } from "effect/persistence"
import { TestClock } from "effect/testing"
import { ComfyConnection, ComfySchema } from "../../src/index.ts"
import { PoolSchema, PromptDirectory } from "../../src/pool/index.ts"

const gpu0 = PoolSchema.BackendId.make("gpu-0")
const gpu1 = PoolSchema.BackendId.make("gpu-1")
const gpu2 = PoolSchema.BackendId.make("gpu-2")

type Directory = PromptDirectory.PromptDirectory["Service"]

// The version of the file the directory has at `ref`, or one no file has.
const versionOf = (directory: Directory, ref: ComfySchema.ImageRef) =>
  Effect.map(directory.getArtifact(ref), (found) =>
    Option.match(found, { onNone: () => -1, onSome: ({ version }) => version })
  )

// Records a copy of the file as it is now.
const recordCopy = (directory: Directory, ref: ComfySchema.ImageRef, to: PoolSchema.BackendId) =>
  Effect.flatMap(versionOf(directory, ref), (version) => directory.recordCopy(ref, version, to))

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

      // set populates recordedAt automatically when omitted.
      yield* directory.set(promptId, { backendId: gpu1, uncertain: false })
      const defaulted = yield* directory.get(promptId)
      assert.isTrue(Option.isSome(defaulted))
      if (Option.isSome(defaulted)) {
        assert.strictEqual(defaulted.value.backendId, gpu1)
        assert.isFalse(defaulted.value.uncertain)
        assert.isTrue(DateTime.isDateTime(defaulted.value.recordedAt))
      }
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
      assert.deepStrictEqual(yield* directory.locateArtifact(ref), [gpu1])

      yield* TestClock.adjust("11 seconds")
      assert.isTrue(Option.isNone(yield* directory.get(promptId)))
      assert.deepStrictEqual(yield* directory.locateArtifact(ref), [])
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
      assert.deepStrictEqual(yield* directory.locateArtifact(inputRef), [gpu0])
      assert.deepStrictEqual(yield* directory.locateArtifact(outputRef), [gpu1])
    }).pipe(Effect.scoped)
  )

  it.effect("adds a copy's backend only while the file is the one that was copied", () =>
    Effect.gen(function* () {
      const directory = Context.get(yield* Layer.build(PromptDirectory.layerMemory()), PromptDirectory.PromptDirectory)
      const ref: ComfySchema.ImageRef = { filename: "cat.png", subfolder: "pets", type: "input" }

      yield* recordCopy(directory, ref, gpu1)
      assert.deepStrictEqual(yield* directory.locateArtifact(ref), [], "a file the directory does not know")

      yield* directory.recordArtifact(ref, gpu0)
      yield* recordCopy(directory, ref, gpu1)
      yield* recordCopy(directory, ref, gpu1)
      assert.deepStrictEqual(yield* directory.locateArtifact(ref), [gpu0, gpu1])

      // An upload under the same name replaces the file, so only its backend
      // holds what the name now means, and a copy of the old file is no copy.
      const old = yield* versionOf(directory, ref)
      yield* directory.recordArtifact(ref, gpu1)
      yield* directory.recordCopy(ref, old, gpu2)
      assert.deepStrictEqual(yield* directory.locateArtifact(ref), [gpu1])

      // Nor is one made while the file was replaced where it was read from.
      const replaced = yield* versionOf(directory, ref)
      yield* directory.recordArtifact(ref, gpu1)
      yield* directory.recordCopy(ref, replaced, gpu2)
      assert.deepStrictEqual(yield* directory.locateArtifact(ref), [gpu1])
    }).pipe(Effect.scoped)
  )

  it.effect("keeps a copied file's backends until the entry expires", () =>
    Effect.gen(function* () {
      const directory = Context.get(
        yield* Layer.build(PromptDirectory.layerMemory({ ttl: "10 seconds" })),
        PromptDirectory.PromptDirectory
      )
      const ref: ComfySchema.ImageRef = { filename: "cat.png", subfolder: "", type: "input" }

      yield* directory.recordArtifact(ref, gpu0)
      yield* TestClock.adjust("6 seconds")
      yield* recordCopy(directory, ref, gpu1)
      yield* TestClock.adjust("6 seconds")
      assert.deepStrictEqual(yield* directory.locateArtifact(ref), [gpu0, gpu1], "a copy renews the entry")

      yield* TestClock.adjust("11 seconds")
      assert.deepStrictEqual(yield* directory.locateArtifact(ref), [])
    }).pipe(Effect.scoped)
  )
})

layer(NodeServices.layer)("PromptDirectory.layerKeyValueStore", (it) => {
  it.effect("persists prompt and artifact ownership across restarts on filesystem KeyValueStore", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const dir = yield* fs.makeTempDirectoryScoped()
      const kvsLayer = KeyValueStore.layerFileSystem(dir)
      const promptId = yield* ComfySchema.randomPromptId
      const reservedId = yield* ComfySchema.randomPromptId
      const releasedId = yield* ComfySchema.randomPromptId
      const artifactRef: ComfySchema.ImageRef = { filename: "render 01.png", subfolder: "sub/dir", type: "output" }

      // Boot #1: record confirmed prompt, STM-reserved prompt, released prompt, and artifact.
      const scope1 = yield* Scope.make()
      const ctx1 = yield* Scope.provide(
        Layer.build(PromptDirectory.layerKeyValueStore({ ttl: "1 hour" }).pipe(Layer.provide(kvsLayer))),
        scope1
      )
      const dir1 = Context.get(ctx1, PromptDirectory.PromptDirectory)
      const now = yield* DateTime.now
      yield* dir1.set(promptId, { backendId: gpu0, uncertain: false, recordedAt: now })
      yield* dir1.getOrReserve(reservedId, Effect.succeed(gpu1))
      yield* dir1.getOrReserve(releasedId, Effect.succeed(gpu0))
      yield* dir1.release(releasedId, gpu0)
      yield* dir1.recordArtifact(artifactRef, gpu1)
      // Closing scope1 flushes every queued STM write to disk.
      yield* Scope.close(scope1, Exit.void)

      // Boot #2: fresh PromptDirectory hydrated from the same directory remembers everything!
      const ctx2 = yield* Layer.build(
        PromptDirectory.layerKeyValueStore({ ttl: "1 hour" }).pipe(Layer.provide(kvsLayer))
      )
      const dir2 = Context.get(ctx2, PromptDirectory.PromptDirectory)

      const loaded = yield* dir2.get(promptId)
      assert.isTrue(Option.isSome(loaded))
      assert.strictEqual(Option.getOrThrow(loaded).backendId, gpu0)
      assert.isFalse(Option.getOrThrow(loaded).uncertain)

      const loadedReserved = yield* dir2.get(reservedId)
      assert.isTrue(Option.isSome(loadedReserved))
      assert.strictEqual(Option.getOrThrow(loadedReserved).backendId, gpu1)

      assert.isTrue(Option.isNone(yield* dir2.get(releasedId)))
      assert.deepStrictEqual(yield* dir2.locateArtifact(artifactRef), [gpu1])
    }).pipe(Effect.scoped)
  )

  it.effect("persists every backend holding a file, and drops an entry stored with one backend", () =>
    Effect.gen(function* () {
      const kvs = Context.get(yield* Layer.build(KeyValueStore.layerMemory), KeyValueStore.KeyValueStore)
      const sharedKvs = Layer.succeed(KeyValueStore.KeyValueStore, kvs)
      const copied: ComfySchema.ImageRef = { filename: "cat.png", subfolder: "pets", type: "input" }
      const old: ComfySchema.ImageRef = { filename: "old.png", subfolder: "", type: "input" }

      const scope1 = yield* Scope.make()
      const dir1 = Context.get(
        yield* Scope.provide(
          Layer.build(PromptDirectory.layerKeyValueStore({ ttl: "1 hour" }).pipe(Layer.provide(sharedKvs))),
          scope1
        ),
        PromptDirectory.PromptDirectory
      )
      yield* dir1.recordArtifact(copied, gpu0)
      yield* recordCopy(dir1, copied, gpu1)
      yield* Scope.close(scope1, Exit.void)

      // effect-comfy 0.0.3 stored one backend per file, as `backendId`.
      const oneBackend = Schema.encodeEffect(
        Schema.fromJsonString(
          Schema.Struct({ artifactKey: Schema.String, backendId: Schema.String, expiresAtMs: Schema.Finite })
        )
      )
      const now = yield* Clock.currentTimeMillis
      yield* kvs.set(
        "comfy-dir-a-old",
        yield* oneBackend({ artifactKey: "input\u{0}\u{0}old.png", backendId: gpu0, expiresAtMs: now + 60_000 })
      )

      const dir2 = Context.get(
        yield* Layer.build(PromptDirectory.layerKeyValueStore({ ttl: "1 hour" }).pipe(Layer.provide(sharedKvs))),
        PromptDirectory.PromptDirectory
      )
      assert.deepStrictEqual(yield* dir2.locateArtifact(copied), [gpu0, gpu1])
      assert.deepStrictEqual(yield* dir2.locateArtifact(old), [])
      assert.isFalse(yield* kvs.has("comfy-dir-a-old"))
    }).pipe(Effect.scoped)
  )

  it.effect("prunes expired entries on restart and never persists rolled-back STM transactions", () =>
    Effect.gen(function* () {
      const kvsCtx = yield* Layer.build(KeyValueStore.layerMemory)
      const sharedKvs = Layer.succeed(KeyValueStore.KeyValueStore, Context.get(kvsCtx, KeyValueStore.KeyValueStore))
      const rolledBackId = yield* ComfySchema.randomPromptId
      const expiringId = yield* ComfySchema.randomPromptId

      const scope1 = yield* Scope.make()
      const ctx1 = yield* Scope.provide(
        Layer.build(PromptDirectory.layerKeyValueStore({ ttl: "10 seconds" }).pipe(Layer.provide(sharedKvs))),
        scope1
      )
      const dir1 = Context.get(ctx1, PromptDirectory.PromptDirectory)

      // Failing STM transaction rolls back both TxHashMap and TxQueue!
      const aborted = yield* Effect.flip(
        Effect.tx(
          Effect.gen(function* () {
            yield* dir1.getOrReserve(rolledBackId, Effect.succeed(gpu0))
            return yield* Effect.fail("rollback" as const)
          })
        )
      )
      assert.strictEqual(aborted, "rollback")

      yield* dir1.getOrReserve(expiringId, Effect.succeed(gpu1))
      yield* Scope.close(scope1, Exit.void)

      // Advance TestClock past TTL before rebooting.
      yield* TestClock.adjust("15 seconds")
      const ctx2 = yield* Layer.build(
        PromptDirectory.layerKeyValueStore({ ttl: "10 seconds" }).pipe(Layer.provide(sharedKvs))
      )
      const dir2 = Context.get(ctx2, PromptDirectory.PromptDirectory)
      assert.isTrue(Option.isNone(yield* dir2.get(rolledBackId)))
      assert.isTrue(Option.isNone(yield* dir2.get(expiringId)))
    }).pipe(Effect.scoped)
  )

  it.effect(
    "deletes evicted & explicitly evicted entries from KVS, avoids case/length collisions, and hydrates newest on cap",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const dir = yield* fs.makeTempDirectoryScoped()
        const kvsLayer = KeyValueStore.layerFileSystem(dir)

        // Boot #1: write 3 prompts with capacity 2 so p1 is evicted, and evict p2 explicitly;
        // also store case-differing & >255-byte artifact names on filesystem KVS.
        const scope1 = yield* Scope.make()
        const ctx1 = yield* Scope.provide(
          Layer.build(PromptDirectory.layerKeyValueStore({ capacity: 2, ttl: "1 hour" }).pipe(Layer.provide(kvsLayer))),
          scope1
        )
        const dir1 = Context.get(ctx1, PromptDirectory.PromptDirectory)
        const p1 = ComfySchema.PromptId.make("prompt-AbC")
        const p2 = ComfySchema.PromptId.make("prompt-abc")
        const p3 = ComfySchema.PromptId.make("prompt-3")
        const now = yield* DateTime.now

        yield* dir1.set(p1, { backendId: gpu0, uncertain: false, recordedAt: now })
        yield* dir1.set(p2, { backendId: gpu1, uncertain: false, recordedAt: now })
        // p3 evicts p1 from memory AND queues RemovePrompt for p1 in KVS.
        yield* dir1.set(p3, { backendId: gpu0, uncertain: false, recordedAt: now })
        // Explicit evict removes p2 from memory AND queues RemovePrompt for p2 in KVS.
        yield* dir1.evict(p2, gpu1)

        // Case-colliding and >255-byte artifact keys both persist distinctly without ENAMETOOLONG.
        const upperRef: ComfySchema.ImageRef = { filename: "FrameA.png", subfolder: "", type: "output" }
        const lowerRef: ComfySchema.ImageRef = { filename: "framea.png", subfolder: "", type: "output" }
        const longRef: ComfySchema.ImageRef = {
          filename: `${String.repeat("x", 300)}.png`,
          subfolder: "nested/dir",
          type: "output"
        }
        yield* dir1.recordArtifact(upperRef, gpu0)
        yield* dir1.recordArtifact(lowerRef, gpu1)
        yield* dir1.recordArtifact(longRef, gpu0)

        yield* Scope.close(scope1, Exit.void)

        // Boot #2 with larger capacity proves p1 & p2 were actually removed on disk, not resurrected!
        const scope2 = yield* Scope.make()
        const ctx2 = yield* Scope.provide(
          Layer.build(
            PromptDirectory.layerKeyValueStore({ capacity: 10, ttl: "1 hour" }).pipe(Layer.provide(kvsLayer))
          ),
          scope2
        )
        const dir2 = Context.get(ctx2, PromptDirectory.PromptDirectory)
        assert.isTrue(Option.isNone(yield* dir2.get(p1)))
        assert.isTrue(Option.isNone(yield* dir2.get(p2)))
        assert.strictEqual(Option.getOrThrow(yield* dir2.get(p3)).backendId, gpu0)
        assert.deepStrictEqual(yield* dir2.locateArtifact(upperRef), [gpu0])
        assert.deepStrictEqual(yield* dir2.locateArtifact(lowerRef), [gpu1])
        assert.deepStrictEqual(yield* dir2.locateArtifact(longRef), [gpu0])

        // Add a newer prompt p4 after advancing TestClock so p4 expires AFTER p3.
        yield* TestClock.adjust("5 seconds")
        const p4 = ComfySchema.PromptId.make("prompt-4")
        yield* dir2.set(p4, { backendId: gpu1, uncertain: false, recordedAt: yield* DateTime.now })
        yield* Scope.close(scope2, Exit.void)

        // Boot #3 with capacity: 1 hydrates deterministically by expiry, keeping the newest entry (p4) and pruning p3.
        const ctx3 = yield* Layer.build(
          PromptDirectory.layerKeyValueStore({ capacity: 1, ttl: "1 hour" }).pipe(Layer.provide(kvsLayer))
        )
        const dir3 = Context.get(ctx3, PromptDirectory.PromptDirectory)
        assert.isTrue(Option.isNone(yield* dir3.get(p3)))
        assert.strictEqual(Option.getOrThrow(yield* dir3.get(p4)).backendId, gpu1)
      }).pipe(Effect.scoped)
  )
})
