/**
 * A map that holds so many entries for so long, read and changed in
 * transactions. The entries set longest ago leave first: once they have expired,
 * or to make room. Whatever keeps a copy of the map is told of each change in
 * the transaction that makes it, so a change that is rolled back is never told.
 */
import { Clock, Duration, Effect, HashMap, Option, TxRef } from "effect"

export interface BoundedTxMap<K, V> {
  readonly get: (key: K) => Effect.Effect<Option.Option<V>>
  readonly set: (key: K, value: V) => Effect.Effect<void>
  /** Removes the entry of `key` when its value is one that `predicate` takes. */
  readonly removeIf: (key: K, predicate: (value: V) => boolean) => Effect.Effect<void>
}

/** What keeps a copy of a map. */
export interface Copy<K, V> {
  readonly set: (key: K, value: V) => Effect.Effect<void>
  readonly remove: (key: K) => Effect.Effect<void>
}

const noCopy: Copy<unknown, unknown> = { set: () => Effect.void, remove: () => Effect.void }

/** An entry of an earlier map. */
export interface Restored<K, V> {
  readonly key: K
  readonly value: V
  /** How long it is valid yet: not at all when this is below zero. */
  readonly timeToLive: Duration.Duration
}

interface Entry<V> {
  readonly value: V
  /** In nanoseconds, on the monotonic clock. */
  readonly expiresAt: bigint
  /** When it was set, counted from the first. */
  readonly turn: number
}

interface State<K, V> {
  readonly entries: HashMap.HashMap<K, Entry<V>>
  /** The keys of `entries` by their turns, which are from `oldest` on and below `next`. */
  readonly turns: HashMap.HashMap<number, K>
  readonly oldest: number
  readonly next: number
}

const without = <K, V>(state: State<K, V>, key: K, { turn }: Entry<V>): State<K, V> => ({
  ...state,
  entries: HashMap.remove(state.entries, key),
  turns: HashMap.remove(state.turns, turn)
})

const withEntry = <K, V>(state: State<K, V>, key: K, value: V, expiresAt: bigint): State<K, V> => {
  const { entries, next, oldest, turns } = Option.match(HashMap.get(state.entries, key), {
    onNone: () => state,
    onSome: (replaced) => without(state, key, replaced)
  })
  return {
    entries: HashMap.set(entries, key, { value, expiresAt, turn: next }),
    turns: HashMap.set(turns, next, key),
    oldest,
    next: next + 1
  }
}

// Takes out the oldest entries while they have expired or are too many.
const trimmed = <K, V>(
  state: State<K, V>,
  capacity: number,
  now: bigint
): [removed: ReadonlyArray<K>, kept: State<K, V>] => {
  const removed: Array<K> = []
  let kept = state
  while (kept.oldest < kept.next) {
    const key = HashMap.get(kept.turns, kept.oldest)
    const entry = Option.flatMap(key, (of) => HashMap.get(kept.entries, of))
    if (Option.isSome(key) && Option.isSome(entry)) {
      if (HashMap.size(kept.entries) <= capacity && entry.value.expiresAt > now) {
        break
      }
      removed.push(key.value)
      kept = without(kept, key.value, entry.value)
    }
    kept = { ...kept, oldest: kept.oldest + 1 }
  }
  return [removed, kept]
}

const expiryOf = (now: bigint, timeToLive: Duration.Duration) => now + Duration.toNanosUnsafe(timeToLive)

/** A map that begins with `restored`, given in the order the entries were set. */
export const make = Effect.fnUntraced(function* <K, V>(options: {
  readonly capacity: number
  readonly timeToLive: Duration.Duration
  readonly restored?: ReadonlyArray<Restored<K, V>>
  readonly copy?: Copy<K, V>
}): Effect.fn.Return<BoundedTxMap<K, V>> {
  const { capacity, copy = noCopy, restored = [] } = options
  const drop = (keys: ReadonlyArray<K>) => Effect.forEach(keys, (key) => copy.remove(key), { discard: true })

  let state: State<K, V> = { entries: HashMap.empty(), turns: HashMap.empty(), oldest: 0, next: 0 }
  const openedAt = yield* Clock.monotonicTimeNanos
  for (const { key, timeToLive, value } of restored) {
    state = withEntry(state, key, value, expiryOf(openedAt, timeToLive))
  }
  const [stale, first] = trimmed(state, capacity, openedAt)
  yield* drop(stale)
  const current = yield* TxRef.make(first)

  return {
    get: (key) =>
      Effect.zipWith(TxRef.get(current), Clock.monotonicTimeNanos, ({ entries }, now) =>
        Option.map(
          Option.filter(HashMap.get(entries, key), ({ expiresAt }) => expiresAt > now),
          ({ value }) => value
        )
      ),
    set: (key, value) =>
      Effect.tx(
        Effect.gen(function* () {
          const now = yield* Clock.monotonicTimeNanos
          const removed = yield* TxRef.modify(current, (before) =>
            trimmed(withEntry(before, key, value, expiryOf(now, options.timeToLive)), capacity, now)
          )
          yield* copy.set(key, value)
          yield* drop(removed)
        })
      ),
    removeIf: (key, predicate) =>
      Effect.tx(
        Effect.gen(function* () {
          const before = yield* TxRef.get(current)
          const entry = Option.filter(HashMap.get(before.entries, key), ({ value }) => predicate(value))
          if (Option.isSome(entry)) {
            yield* TxRef.set(current, without(before, key, entry.value))
            yield* drop([key])
          }
        })
      )
  }
})
