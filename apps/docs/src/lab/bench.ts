/**
 * A lab in the page. Every run gets a new one, since what the last run left
 * undone on its servers would be in the way of the next. Cables stay as they
 * are from one to the next.
 */
import { Effect, HashSet, Option, Ref, type Scope, Stream } from "effect"

/** Programs and servers on a network of their own, and that network's cables. */
export interface Lab<Args, Seen> {
  readonly run: (args: Args) => Stream.Stream<Seen>
  /** Pulls a server's cable, or puts it back in. */
  readonly move: (server: number, isIn: boolean) => Effect.Effect<void>
}

export const make = <Args, Seen>(loaded: Effect.Effect<Effect.Effect<Lab<Args, Seen>, never, Scope.Scope>>) =>
  Effect.gen(function* () {
    const out = yield* Ref.make(HashSet.empty<number>())
    const current = yield* Ref.make(Option.none<Lab<Args, Seen>>())
    return {
      run: (args) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const lab = yield* yield* loaded
            yield* Effect.forEach(yield* Ref.get(out), (server) => lab.move(server, false), { discard: true })
            yield* Ref.set(current, Option.some(lab))
            return lab.run(args)
          })
        ),
      move: (server, isIn) =>
        Effect.gen(function* () {
          yield* Ref.update(out, (servers) => (isIn ? HashSet.remove(servers, server) : HashSet.add(servers, server)))
          yield* Option.match(yield* Ref.get(current), {
            onNone: () => Effect.void,
            onSome: (lab) => lab.move(server, isIn)
          })
        })
    } satisfies Lab<Args, Seen>
  })
