/**
 * Remembers what ComfyUI did for the tries of this page, to say from the others
 * why one of them was slow. `effect-comfy/records` does the comparing; here its
 * records are only kept, for as long as the page is open.
 *
 * @since 0.0.0
 */
import { Array, Effect, Option, Predicate, Result } from "effect"
import { RunHistory, type RunRecord, RunRecords, RunWords } from "effect-comfy/records"

/**
 * Records of runs in this page's memory, and what they tell about the run with a
 * prompt's id.
 *
 * @since 0.0.0
 * @category models
 */
export interface Memory {
  readonly records: RunRecords.RunRecords["Service"]
  readonly slowBecause: (promptId: string) => Option.Option<string>
}

// The library's own words name the nodes, which says nothing to someone who only sees this page.
const because = ({ reasons: [first, ...more] }: { readonly reasons: ReadonlyArray<RunHistory.Reason> }): string =>
  first === undefined
    ? ""
    : // Loading explains the rest of a slow first try too: whatever ran anew then waited for the same thing.
      Array.some([first, ...more], (reason) => Predicate.isTagged(reason, "Loading"))
      ? "The model had to be loaded first."
      : RunHistory.Reason.match(first, {
          Loading: () => "The model had to be loaded first.",
          Anew: () => "ComfyUI had to do again what it had ready for the others.",
          More: () => "It had more to do than the others.",
          Busy: () => "Something else was probably using the graphics card.",
          Longer: () => "The others don\u2019t show why."
        })

/**
 * A memory with nothing in it.
 *
 * @since 0.0.0
 * @category constructors
 */
export const makeMemory = (): Memory => {
  const kept = new Map<string, RunRecord.RunRecord>()
  const newest = () => Array.reverse(Array.fromIterable(kept.values()))
  return {
    records: RunRecords.RunRecords.of({
      directory: Option.none(),
      // Nothing is written down, so there is nothing to hide: a text is its own mark.
      marker: Effect.succeed({ id: "page", mark: (text) => Effect.succeed(text) }),
      save: (record) => Effect.sync(() => void kept.set(record.id, record)),
      prune: Effect.void,
      recent: (limit) =>
        Effect.sync(() =>
          Array.map(Array.take(newest(), limit), (record) => ({ id: record.id, record: Result.succeed(record) }))
        ),
      inProgress: Effect.sync(() => Array.filter(newest(), ({ outcome }) => outcome === undefined)),
      find: (run) =>
        Effect.fromOption(
          Option.fromUndefinedOr(kept.get(run)),
          () => new RunRecords.RunNotFound({ run, directory: "the page" })
        )
    }),
    slowBecause: (promptId) => {
      const runs = newest()
      return Array.findFirst(runs, (run) => run.promptId === promptId).pipe(
        Option.flatMap(({ id }) => RunHistory.slow(RunHistory.make(runs), id)),
        // That it took long is plain to see. It is only worth a word when the reason is known.
        Option.filter(({ reasons }) => reasons.length > 0),
        Option.map((slow) => `${RunWords.took(slow)}. ${because(slow)}`)
      )
    }
  }
}
