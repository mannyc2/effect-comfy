/**
 * What a pool remembers of its prompts and files, in memory and with a copy in a
 * store, and what is left of it once the program starts again.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, describe, expectTypeOf, it } from "@effect/vitest"
import { Array, Context, DateTime, Effect, FileSystem, Layer, Option, Ref, Schema, type Scope, String } from "effect"
import type { HttpClient } from "effect/http"
import { KeyValueStore } from "effect/persistence"
import type { Socket } from "effect/socket"
import { TestClock } from "effect/testing"
import { ComfyConnection, ComfySchema } from "../../src/index.ts"
import { ComfyBackends, type PoolSchema, PromptDirectory } from "../../src/pool/index.ts"
import { defectOf } from "../defects.ts"
import { gpu0, gpu1, gpu2 } from "../pools.ts"

type Directory = PromptDirectory.PromptDirectory
type Options = PromptDirectory.KeyValueStoreOptions

const cat = ComfySchema.PromptId.make("a cat")
const dog = ComfySchema.PromptId.make("a dog")
const fox = ComfySchema.PromptId.make("a fox")

const fileOf = (type: ComfySchema.ImageRef["type"], filename = "cat.png", subfolder = ""): ComfySchema.ImageRef => ({
  filename,
  subfolder,
  type
})
const upload = fileOf("input")

const confirmed = (backendId: PoolSchema.BackendId) => ({ backendId, uncertain: false })

const memoryStore = Effect.map(Layer.build(KeyValueStore.layerMemory), (context) =>
  Context.get(context, KeyValueStore.KeyValueStore)
)

const over = (store: KeyValueStore.KeyValueStore, options?: Options) =>
  Effect.provideService(PromptDirectory.keyValueStore(options), KeyValueStore.KeyValueStore, store)

/** What `use` does with the directory of one run of a program, which ends with it. */
const run = <A, E, R>(
  store: KeyValueStore.KeyValueStore,
  use: (directory: Directory) => Effect.Effect<A, E, R>,
  options?: Options
) => Effect.scoped(Effect.flatMap(over(store, options), (directory) => use(directory)))

/** Both ways to have a directory, by where it is. */
const directories: ReadonlyArray<
  readonly [where: string, make: (options?: Options) => Effect.Effect<Directory, never, Scope.Scope>]
> = [
  ["in memory", (options) => PromptDirectory.memory(options)],
  ["in a store", (options) => Effect.flatMap(memoryStore, (store) => over(store, options))]
]

const ownerOf = (directory: Directory, promptId: ComfySchema.PromptId) =>
  Effect.map(directory.get(promptId), (owner) => Option.getOrUndefined(Option.map(owner, ({ backendId }) => backendId)))

const setAll = (directory: Directory, promptIds: ReadonlyArray<ComfySchema.PromptId>) =>
  Effect.forEach(promptIds, (promptId) => directory.set(promptId, confirmed(gpu0)), { discard: true })

const versionOf = (directory: Directory, ref: ComfySchema.ImageRef) =>
  Effect.map(directory.getArtifact(ref), (found) => Option.getOrUndefined(Option.map(found, ({ version }) => version)))

// Records a copy of the file as it is now.
const copyTo = (directory: Directory, ref: ComfySchema.ImageRef, to: PoolSchema.BackendId) =>
  Effect.flatMap(versionOf(directory, ref), (version) => directory.recordCopy(ref, version ?? 0, to))

describe("the options", () => {
  it.effect.each<readonly [option: string, options: Options, value: string, expected: string]>([
    ["capacity", { capacity: 0 }, "0", "a positive integer"],
    ["artifactCapacity", { artifactCapacity: 1.5 }, "1.5", "a positive integer"],
    ["ttl", { ttl: "0 seconds" }, '"0 seconds"', "a finite duration longer than zero"]
  ])("a directory cannot have any %s", ([option, options, value, expected]) =>
    Effect.gen(function* () {
      for (const [, make] of directories) {
        assert.deepStrictEqual(
          yield* defectOf(make(options)),
          new ComfyConnection.InvalidOption({ option, value, expected })
        )
      }
    })
  )
})

describe("a prompt", () => {
  it.effect.each(directories)("is reserved once, whoever asks at the same time, %s", ([, make]) =>
    Effect.gen(function* () {
      const directory = yield* make()
      const chosen = yield* Ref.make(0)
      const choose = Effect.as(
        Ref.update(chosen, (times) => times + 1),
        gpu0
      )
      const reservations = yield* Effect.all(
        Array.makeBy(16, () => directory.getOrReserve(cat, choose)),
        { concurrency: 16 }
      )
      assert.strictEqual(Array.filter(reservations, ({ existing }) => !existing).length, 1)
      assert.isTrue(Array.every(reservations, ({ backendId }) => backendId === gpu0))
      assert.strictEqual(yield* Ref.get(chosen), 1)
      assert.deepStrictEqual(
        yield* directory.get(cat),
        Option.some({ backendId: gpu0, uncertain: true, recordedAt: DateTime.makeUnsafe(0) })
      )
    })
  )

  it.effect.each(directories)("is not reserved when none is chosen, or the transaction fails, %s", ([, make]) =>
    Effect.gen(function* () {
      const directory = yield* make()
      assert.strictEqual(yield* Effect.flip(directory.getOrReserve(cat, Effect.fail("none is up"))), "none is up")
      const rolledBack = Effect.andThen(directory.getOrReserve(cat, Effect.succeed(gpu0)), Effect.fail("no slot"))
      assert.strictEqual(yield* Effect.flip(Effect.tx(rolledBack)), "no slot")
      assert.isUndefined(yield* ownerOf(directory, cat))
    })
  )

  it.effect.each<
    readonly [
      what: string,
      uncertain: boolean,
      call: "release" | "evict",
      by: PoolSchema.BackendId,
      left: PoolSchema.BackendId | undefined
    ]
  >([
    ["a release takes back a reservation", true, "release", gpu0, undefined],
    ["a release leaves another backend's reservation", true, "release", gpu1, gpu0],
    ["a release leaves a prompt that is queued", false, "release", gpu0, gpu0],
    ["an eviction takes a reservation", true, "evict", gpu0, undefined],
    ["an eviction takes a prompt that is queued", false, "evict", gpu0, undefined],
    ["an eviction leaves another backend's prompt", false, "evict", gpu1, gpu0]
  ])("%s", ([, uncertain, call, by, left]) =>
    Effect.gen(function* () {
      const directory = yield* PromptDirectory.memory()
      yield* directory.set(cat, { backendId: gpu0, uncertain })
      yield* directory[call](cat, by)
      assert.strictEqual(yield* ownerOf(directory, cat), left)
    })
  )

  it.effect("was recorded now, unless its record says when", () =>
    Effect.gen(function* () {
      const directory = yield* PromptDirectory.memory()
      yield* TestClock.adjust("3 seconds")
      yield* directory.set(cat, confirmed(gpu0))
      yield* directory.set(dog, { ...confirmed(gpu1), recordedAt: DateTime.makeUnsafe(1) })
      const recordedAt = (promptId: ComfySchema.PromptId) =>
        Effect.map(directory.get(promptId), (owner) =>
          Option.map(owner, (found) => DateTime.toEpochMillis(found.recordedAt))
        )
      assert.deepStrictEqual([yield* recordedAt(cat), yield* recordedAt(dog)], [Option.some(3000), Option.some(1)])
    })
  )
})

describe("a file", () => {
  it.effect.each<
    readonly [type: ComfySchema.ImageRef["type"], what: string, holders: ReadonlyArray<PoolSchema.BackendId>]
  >([
    ["input", "the last upload replaces the others", [gpu0]],
    ["output", "each backend has made one of its own, the last first", [gpu0, gpu1]],
    ["temp", "each backend has made one of its own, the last first", [gpu0, gpu1]]
  ])("of a name in the %s folder is on the backends that hold it: %s", ([type, , holders]) =>
    Effect.gen(function* () {
      const directory = yield* PromptDirectory.memory()
      const ref = fileOf(type)
      assert.deepStrictEqual(yield* directory.locateArtifact(ref), [])
      for (const backendId of [gpu0, gpu1, gpu0]) {
        yield* directory.recordArtifact(ref, backendId)
      }
      assert.deepStrictEqual(yield* directory.locateArtifact(ref), holders)
      // The same name elsewhere is another file.
      for (const other of [fileOf(type === "input" ? "temp" : "input"), fileOf(type, "cat.png", "pets")]) {
        assert.deepStrictEqual(yield* directory.locateArtifact(other), [])
      }
    })
  )

  it.effect("is also where it was copied to, once each, in the order of the copies", () =>
    Effect.gen(function* () {
      const directory = yield* PromptDirectory.memory()
      yield* copyTo(directory, upload, gpu1)
      assert.deepStrictEqual(yield* directory.locateArtifact(upload), [], "a file nobody has recorded")
      yield* directory.recordArtifact(upload, gpu0)
      for (const to of [gpu2, gpu1, gpu2, gpu0]) {
        yield* copyTo(directory, upload, to)
      }
      assert.deepStrictEqual(yield* directory.locateArtifact(upload), [gpu0, gpu2, gpu1])
    })
  )

  it.effect("stays one to replace any of its name until an upload says otherwise", () =>
    Effect.gen(function* () {
      const directory = yield* PromptDirectory.memory()
      const replaces = Effect.map(directory.getArtifact(upload), (found) => Option.getOrThrow(found).replaces)
      yield* directory.recordArtifact(upload, gpu0, { replaces: true })
      yield* directory.recordArtifact(upload, gpu1)
      assert.isTrue(yield* replaces)
      yield* directory.recordArtifact(upload, gpu1, { replaces: false })
      assert.isFalse(yield* replaces)
    })
  )

  it.effect.each([gpu0, gpu1])("replaced on %s while it was copied has no copy", (backendId) =>
    Effect.gen(function* () {
      const directory = yield* PromptDirectory.memory()
      yield* directory.recordArtifact(upload, gpu0)
      const read = yield* versionOf(directory, upload)
      yield* directory.recordArtifact(upload, backendId)
      yield* directory.recordCopy(upload, read ?? -1, gpu2)
      assert.deepStrictEqual(yield* directory.locateArtifact(upload), [backendId])
    })
  )
})

describe("an entry", () => {
  it.effect.each(directories)("expires, counted from when it was last set, %s", ([, make]) =>
    Effect.gen(function* () {
      const directory = yield* make({ ttl: "10 seconds" })
      const known = Effect.all([
        ownerOf(directory, cat),
        ownerOf(directory, dog),
        directory.locateArtifact(upload),
        directory.locateArtifact(fileOf("output"))
      ])
      yield* directory.set(cat, confirmed(gpu0))
      yield* directory.set(dog, confirmed(gpu0))
      yield* directory.recordArtifact(upload, gpu0)
      yield* directory.recordArtifact(fileOf("output"), gpu0)
      yield* TestClock.adjust("6 seconds")
      assert.deepStrictEqual(yield* known, [gpu0, gpu0, [gpu0], [gpu0]])
      yield* directory.set(cat, confirmed(gpu1))
      yield* copyTo(directory, upload, gpu1)
      yield* TestClock.adjust("4 seconds")
      assert.deepStrictEqual(yield* known, [gpu1, undefined, [gpu0, gpu1], []])
      yield* TestClock.adjust("6 seconds")
      assert.deepStrictEqual(yield* known, [undefined, undefined, [], []])
    })
  )

  it.effect.each(directories)("leaves for a new one when it was set longest ago, %s", ([, make]) =>
    Effect.gen(function* () {
      const directory = yield* make({ capacity: 2, artifactCapacity: 1 })
      const owners = Effect.forEach([cat, dog, fox], (promptId) => ownerOf(directory, promptId))
      yield* directory.set(cat, confirmed(gpu0))
      yield* directory.set(dog, confirmed(gpu0))
      yield* directory.set(cat, confirmed(gpu1))
      yield* directory.get(dog)
      yield* directory.set(fox, confirmed(gpu0))
      assert.deepStrictEqual(yield* owners, [gpu1, undefined, gpu0])

      // One that was taken out leaves its room.
      yield* directory.evict(cat, gpu1)
      yield* directory.set(dog, confirmed(gpu1))
      assert.deepStrictEqual(yield* owners, [undefined, gpu1, gpu0])

      // The files have a limit of their own.
      yield* directory.recordArtifact(upload, gpu0)
      yield* directory.recordArtifact(fileOf("output"), gpu0)
      assert.deepStrictEqual(yield* directory.locateArtifact(upload), [])
      assert.deepStrictEqual(yield* directory.locateArtifact(fileOf("output")), [gpu0])
      assert.deepStrictEqual(yield* owners, [undefined, gpu1, gpu0])
    })
  )
})

describe("a directory in a store", () => {
  it("needs the store around the pool it is given to, which the pool's type says", () => {
    const pool = ComfyBackends.layer(
      { "gpu-0": { connection: { baseUrl: new URL("http://127.0.0.1:8188") } } },
      { promptDirectory: PromptDirectory.keyValueStore() }
    )
    expectTypeOf<Layer.Services<typeof pool>>().toEqualTypeOf<
      HttpClient.HttpClient | Socket.WebSocketConstructor | KeyValueStore.KeyValueStore
    >()
  })

  it.effect("is the same after a restart", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore
      const recordedAt = DateTime.makeUnsafe(5)
      yield* run(store, (directory) =>
        Effect.gen(function* () {
          yield* directory.set(cat, { ...confirmed(gpu0), recordedAt })
          yield* directory.getOrReserve(dog, Effect.succeed(gpu1))
          yield* directory.getOrReserve(fox, Effect.succeed(gpu1))
          yield* directory.release(fox, gpu1)
          yield* directory.recordArtifact(upload, gpu0, { replaces: true })
          yield* copyTo(directory, upload, gpu1)
        })
      )
      yield* run(store, (directory) =>
        Effect.gen(function* () {
          assert.deepStrictEqual(yield* directory.get(cat), Option.some({ ...confirmed(gpu0), recordedAt }))
          assert.deepStrictEqual(
            yield* directory.get(dog),
            Option.some({ backendId: gpu1, uncertain: true, recordedAt: DateTime.makeUnsafe(0) })
          )
          assert.isUndefined(yield* ownerOf(directory, fox))
          assert.deepStrictEqual(
            yield* directory.getArtifact(upload),
            Option.some({ holders: [gpu0, gpu1], version: 0, replaces: true })
          )
        })
      )
    })
  )

  it.effect("goes on counting an entry's time, and forgets what expired in between", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore
      const options = { ttl: "10 seconds" } as const
      yield* run(store, (directory) => directory.set(cat, confirmed(gpu0)), options)
      yield* TestClock.adjust("6 seconds")
      yield* run(
        store,
        (directory) =>
          Effect.gen(function* () {
            yield* directory.set(dog, confirmed(gpu0))
            assert.strictEqual(yield* ownerOf(directory, cat), gpu0)
            yield* TestClock.adjust("4 seconds")
            assert.isUndefined(yield* ownerOf(directory, cat))
          }),
        options
      )
      assert.strictEqual(yield* store.size, 2)
      assert.strictEqual(yield* run(store, (directory) => ownerOf(directory, dog), options), gpu0)
      assert.strictEqual(yield* store.size, 1)
    })
  )

  it.effect("takes out of the store what leaves memory", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore
      const options = { capacity: 2, artifactCapacity: 1, ttl: "10 seconds" } as const
      const left = (use: (directory: Directory) => Effect.Effect<unknown>) =>
        Effect.andThen(run(store, use, options), store.size)
      assert.strictEqual(yield* left((directory) => setAll(directory, [cat, dog, fox])), 2)
      assert.strictEqual(yield* left((directory) => directory.evict(fox, gpu0)), 1)
      yield* TestClock.adjust("11 seconds")
      assert.strictEqual(yield* left((directory) => directory.recordArtifact(upload, gpu0)), 1)
      assert.strictEqual(yield* left((directory) => directory.recordArtifact(fileOf("temp"), gpu0)), 1)
      // An expired entry goes with the next one that is set.
      const twoInTurn = yield* left((directory) =>
        setAll(directory, [cat]).pipe(
          Effect.andThen(TestClock.adjust("11 seconds")),
          Effect.andThen(setAll(directory, [dog]))
        )
      )
      assert.strictEqual(twoInTurn, 2)
    })
  )

  it.effect("keeps the newest entries when it may hold fewer than before", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore
      yield* run(store, (directory) =>
        Effect.forEach([cat, dog, fox, cat], (promptId) =>
          Effect.andThen(directory.set(promptId, confirmed(gpu0)), TestClock.adjust("1 second"))
        )
      )
      const owners = yield* run(
        store,
        (directory) => Effect.forEach([cat, dog, fox], (promptId) => ownerOf(directory, promptId)),
        { capacity: 1 }
      )
      assert.deepStrictEqual(owners, [gpu0, undefined, undefined])
      assert.strictEqual(yield* store.size, 1)
    })
  )

  it.effect("takes a file of effect-comfy 0.0.15 for one that replaces no other", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore
      const old = { artifactKey: "input\u{0}\u{0}cat.png", backendIds: [gpu0], expiresAtMs: 60_000 }
      yield* store.set("comfy-dir-a-old", yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Json))(old))
      const found = yield* run(store, (directory) => directory.getArtifact(upload))
      assert.deepStrictEqual(found, Option.some({ holders: [gpu0], version: 0, replaces: false }))
    })
  )

  it.effect("removes an entry it cannot read, such as one of effect-comfy 0.0.3, and takes the others", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore
      yield* run(store, (directory) => directory.set(cat, confirmed(gpu0)))
      const old = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Json))({
        artifactKey: "input\u{0}\u{0}cat.png",
        backendId: gpu0,
        expiresAtMs: 60_000
      })
      yield* store.set("comfy-dir-a-old", old)
      yield* store.set("comfy-dir-p-torn", String.slice(old, 0, 20))
      yield* store.set("another program's", old)
      yield* run(store, (directory) =>
        Effect.gen(function* () {
          assert.deepStrictEqual(yield* directory.locateArtifact(upload), [])
          assert.strictEqual(yield* ownerOf(directory, cat), gpu0)
        })
      )
      assert.deepStrictEqual(
        yield* Effect.forEach(["comfy-dir-a-old", "comfy-dir-p-torn", "another program's"], (key) => store.has(key)),
        [false, false, true]
      )
    })
  )

  it.effect("shares the store with one of another prefix", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore
      yield* run(store, (directory) => directory.set(cat, confirmed(gpu0)), { prefix: "here-" })
      const ownerIn = (prefix: string) => run(store, (directory) => ownerOf(directory, cat), { prefix })
      assert.deepStrictEqual([yield* ownerIn("here-"), yield* ownerIn("there-")], [gpu0, undefined])
    })
  )

  it.effect("works from memory while the store fails", () =>
    Effect.gen(function* () {
      const full = Effect.fail(new KeyValueStore.KeyValueStoreError({ method: "any", message: "the disk is full" }))
      const store = { ...(yield* memoryStore), keys: full, set: () => full, remove: () => full }
      const kept = yield* run(store, (directory) =>
        Effect.gen(function* () {
          yield* directory.set(cat, confirmed(gpu0))
          yield* directory.set(dog, confirmed(gpu0))
          yield* directory.evict(dog, gpu0)
          return [yield* ownerOf(directory, cat), yield* ownerOf(directory, dog)]
        })
      )
      assert.deepStrictEqual(kept, [gpu0, undefined])
    })
  )

  it.effect("keeps apart names that a file system takes for one, or for too long", () =>
    Effect.gen(function* () {
      const platform = yield* Layer.build(NodeServices.layer)
      const folder = yield* Context.get(platform, FileSystem.FileSystem).makeTempDirectoryScoped()
      const files = KeyValueStore.layerFileSystem(folder).pipe(Layer.provide(Layer.succeedContext(platform)))
      const store = Context.get(yield* Layer.build(files), KeyValueStore.KeyValueStore)
      const names = ["Cat.png", "cat.png", `${String.repeat("x", 300)}.png`, "../cat.png"]
      const held = Array.zip(names, [gpu0, gpu1, gpu2, gpu0])
      yield* run(store, (directory) =>
        Effect.forEach(held, ([name, backendId]) => directory.recordArtifact(fileOf("output", name), backendId))
      )
      assert.deepStrictEqual(
        yield* run(store, (directory) =>
          Effect.forEach(names, (name) => directory.locateArtifact(fileOf("output", name)))
        ),
        Array.map(held, ([, backendId]) => [backendId])
      )
    })
  )
})
