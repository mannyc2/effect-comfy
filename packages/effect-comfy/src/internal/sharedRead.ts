/**
 * One read for all who ask at about the same time. ComfyUI's queue comes with
 * every workflow that waits in it, so 200 runs that each read it cost ComfyUI,
 * which makes the answer on the thread that serves everyone, 200 times as much.
 *
 * Who asks says how much it knows already, as the number of reads that had
 * begun by then (`begun`): only one that began later tells it anything. (Two
 * readings of a clock can be the same, a browser's above all.) One read goes on
 * at a time. Whoever asks meanwhile waits for the next, and shares it.
 */
import { type Duration, Effect, Option, Ref, Result, Stream, SubscriptionRef } from "effect"
import { makeGate } from "./gate.ts"
import { now } from "./monotonic.ts"

/** What a read gave, and when. */
export interface Answer<A> {
  readonly value: A
  readonly at: Duration.Duration
}

/** A read that is shared. */
export interface SharedRead<A, E> {
  readonly begun: Effect.Effect<number>
  /** What the latest read gave, when it is not among the first `known`, or else what the next gives or fails with. */
  readonly newerThan: (known: number) => Effect.Effect<Answer<A>, E>
}

interface Read<A, E> {
  readonly number: number
  readonly at: Duration.Duration
  readonly result: Result.Result<A, E>
}

/**
 * Shares `read`. One that takes longer than `patience` no longer holds up the
 * next, and who began it takes what the next gives, if that is there first.
 */
export const makeSharedRead = Effect.fnUntraced(function* <A, E>(
  read: Effect.Effect<A, E>,
  patience: Duration.Duration
): Effect.fn.Return<SharedRead<A, E>> {
  const begun = yield* Ref.make(0)
  const latest = yield* SubscriptionRef.make(Option.none<Read<A, E>>())
  const turn = yield* makeGate<"read">()

  // An interrupted one gave nothing, so the next in line reads for itself.
  const make = Effect.gen(function* () {
    const number = yield* Ref.updateAndGet(begun, (count) => count + 1)
    const result = yield* Effect.result(read)
    const made: Read<A, E> = { number, at: yield* now, result }
    yield* SubscriptionRef.update(latest, (last) =>
      Option.exists(last, (it) => it.number > number) ? last : Option.some(made)
    )
    return made
  })

  const newerThan = Effect.fnUntraced(function* (known: number) {
    const before = Option.getOrUndefined(yield* SubscriptionRef.get(latest))
    // A failure from before the call says nothing of ComfyUI now.
    const from = before !== undefined && Result.isFailure(before.result) ? Math.max(known, before.number) : known
    const newerIn = (last: Option.Option<Read<A, E>>) => Option.filter(last, (it) => it.number > from)
    const newer = Effect.map(SubscriptionRef.get(latest), (last) => newerIn(last))
    const letNext = yield* turn(
      "read",
      Effect.map(newer, (last) => Option.isSome(last))
    )
    const shared = yield* newer
    if (Option.isSome(shared)) {
      return shared.value
    }
    yield* Effect.forkScoped(Effect.delay(letNext, patience))
    const another = SubscriptionRef.changes(latest).pipe(
      Stream.filterMap((last) => Result.fromOption(newerIn(last), () => undefined)),
      Stream.runHead,
      Effect.flatMap((found) => (Option.isSome(found) ? Effect.succeed(found.value) : Effect.never))
    )
    return yield* Effect.raceFirst(make, another)
  }, Effect.scoped)

  return {
    begun: Ref.get(begun),
    newerThan: (known) =>
      Effect.flatMap(newerThan(known), ({ at, result }) =>
        Effect.map(Effect.fromResult(result), (value) => ({ at, value }))
      )
  }
})
