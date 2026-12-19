/**
 * Work that takes effects on what a `Ref` holds, without holding the `Ref`
 * meanwhile: the fake ComfyUI's `/upload/mask` decodes the original image and
 * encodes the mask, then writes it only if the original is still the one it
 * read, as ComfyUI, which reads and writes in one step, would.
 */
import { Effect, Equal, Option, Ref } from "effect"
import type { Equivalence } from "effect"

/**
 * Runs `work` on what `watched` picks from `ref`, then gives what `write`
 * makes of the state and the work's result, and sets the state it gives, in
 * one step, if `watched` still picks the same value. Otherwise something
 * changed it meanwhile, and it starts over from a fresh read.
 *
 * "The same" is `equivalence`, by default Effect's structural `Equal`, so a
 * `watched` that builds a new value on each read (an `Option`, a struct, a
 * copy of some bytes) still finds it unchanged.
 */
export const modifyAfter = Effect.fnUntraced(function* <S, W, A, B, E, R>(
  ref: Ref.Ref<S>,
  watched: (state: S) => W,
  work: (value: W) => Effect.Effect<A, E, R>,
  write: (state: S, done: A) => readonly [B, S],
  equivalence: Equivalence.Equivalence<W> = Equal.asEquivalence<W>()
): Effect.fn.Return<B, E, R> {
  const before = watched(yield* Ref.get(ref))
  const done = yield* work(before)
  const written = yield* Ref.modify(ref, (state): readonly [Option.Option<B>, S] => {
    if (!equivalence(watched(state), before)) {
      return [Option.none(), state]
    }
    const [result, next] = write(state, done)
    return [Option.some(result), next]
  })
  return Option.isSome(written) ? written.value : yield* modifyAfter(ref, watched, work, write, equivalence)
})
