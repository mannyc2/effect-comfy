/**
 * `BoundedTxMap`s with a copy in a `KeyValueStore`, from which the next process
 * takes them up again.
 *
 * Reads and transactions touch memory alone. The changes that transactions
 * commit wait in one queue, and one fiber writes them in the order they were
 * committed. The scope closes once all are written.
 */
import { Array, type Cause, Clock, Duration, Effect, Fiber, Number, Option, Order, type Schema, TxQueue } from "effect"
import { Digest } from "effect/crypto"
import { KeyValueStore } from "effect/persistence"
import * as BoundedTxMap from "./boundedTxMap.ts"

type StoreError = KeyValueStore.KeyValueStoreError | Schema.SchemaError

/** Writes in the background, one after the other, all of them before the scope closes. */
export const makeWriter = Effect.gen(function* () {
  const writes = yield* TxQueue.unbounded<Effect.Effect<void, StoreError>, Cause.Done>()
  const writing = Effect.forever(
    Effect.flatMap(TxQueue.take(writes), (write) =>
      Effect.uninterruptible(
        Effect.catchCause(write, (cause) => Effect.logWarning("PromptDirectory KeyValueStore write failed", cause))
      )
    )
  ).pipe(Effect.catchTag("Done", () => Effect.void))
  const fiber = yield* Effect.forkScoped(writing, { startImmediately: true })
  yield* Effect.addFinalizer(() => Effect.andThen(TxQueue.end(writes), Fiber.join(fiber)))
  return (write: Effect.Effect<void, StoreError>): Effect.Effect<void> => Effect.asVoid(TxQueue.offer(writes, write))
})

const byExpiry = Order.mapInput(Number.Order, (stored: { readonly expiresAtMs: number }) => stored.expiresAtMs)

// What the store holds, the first to expire first. What it cannot read is
// removed: an entry that an older version wrote in another form.
const readAll = Effect.fnUntraced(function* <A extends { readonly expiresAtMs: number }>(
  label: string,
  store: KeyValueStore.SchemaStore<Schema.Codec<A, unknown>>
) {
  const keys = yield* store.keys.pipe(
    Effect.catch((error) =>
      Effect.as(Effect.logWarning(`PromptDirectory failed to list persisted ${label}`, error), Array.empty<string>())
    )
  )
  const removed = (key: string) =>
    store
      .remove(key)
      .pipe(Effect.catch((error) => Effect.logWarning(`PromptDirectory failed to remove one of its ${label}`, error)))
  const read = yield* Effect.forEach(
    keys,
    (key) =>
      store
        .get(key)
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning(`PromptDirectory removes an entry of its ${label} that it cannot read`, error).pipe(
              Effect.andThen(removed(key)),
              Effect.as(Option.none<A>())
            )
          )
        ),
    { concurrency: 16 }
  )
  return Array.sort(Array.getSomes(read), byExpiry)
})

/** A map whose entries `store` keeps in the form of `schema`. */
export const make = Effect.fnUntraced(function* <K, V, A extends { readonly expiresAtMs: number }>(options: {
  /** What the entries are, for the log. */
  readonly label: string
  readonly capacity: number
  readonly timeToLive: Duration.Duration
  readonly store: KeyValueStore.KeyValueStore
  readonly schema: Schema.Codec<A, unknown>
  readonly write: Effect.Success<typeof makeWriter>
  readonly nameOf: (key: K) => string
  readonly stored: (key: K, value: V, expiresAtMs: number) => A
  readonly restored: (stored: A) => readonly [key: K, value: V]
}) {
  const { capacity, label, nameOf, restored, stored, timeToLive, write } = options
  const store = KeyValueStore.toSchemaStore(options.store, options.schema)
  const digest = yield* Digest.Digest
  // A hash, since a file system may tell no upper from lower case and takes only short names.
  const at = <B, E>(key: K, use: (storeKey: string) => Effect.Effect<B, E>) =>
    Effect.flatMap(digest.digestHex(Digest.sha256, new TextEncoder().encode(nameOf(key))), (hash) => use(hash))

  const found = yield* readAll(label, store)
  const openedAt = yield* Clock.currentTimeMillis
  return yield* BoundedTxMap.make<K, V>({
    capacity,
    timeToLive,
    restored: Array.map(found, (entry) => {
      const [key, value] = restored(entry)
      return { key, value, timeToLive: Duration.millis(entry.expiresAtMs - openedAt) }
    }),
    copy: {
      set: (key, value) =>
        Effect.flatMap(Clock.currentTimeMillis, (now) =>
          write(at(key, (hash) => store.set(hash, stored(key, value, now + Duration.toMillis(timeToLive)))))
        ),
      remove: (key) => write(at(key, (hash) => store.remove(hash)))
    }
  })
})
