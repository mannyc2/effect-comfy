/**
 * A lab in the page. Every run gets a new one, since what the last run left
 * undone on its servers would be in the way of the next. Cables stay as they
 * are from one to the next.
 */
import { Effect, HashSet, Option, Ref, Schema, type Scope, Stream } from "effect"
import { DidNotLoad } from "../app/chunk.ts"

/** The program in a lab ended without what it asked for: a cable was out for longer than it goes on trying. */
export class GaveUp extends Schema.TaggedError<GaveUp, { readonly brand: unique symbol }>()("GaveUp", {
  /** What the library said of it. */
  reason: Schema.String
}) {
  override get message(): string {
    return `Your program gave up: ${this.reason}`
  }
}

/** Why a figure has nothing more to show. */
export const Failure = Schema.Union([DidNotLoad, GaveUp])
export type Failure = typeof Failure.Type

/** Programs and servers on a network of their own, and that network's cables. */
export interface Lab<Args, Seen, E = GaveUp> {
  readonly run: (args: Args) => Stream.Stream<Seen, E>
  /** Pulls a server's cable, or puts it back in. */
  readonly move: (server: number, isIn: boolean) => Effect.Effect<void>
}

export const make = <Args, Seen>(fresh: Effect.Effect<Lab<Args, Seen>, DidNotLoad, Scope.Scope>) =>
  Effect.gen(function* () {
    const out = yield* Ref.make(HashSet.empty<number>())
    const current = yield* Ref.make(Option.none<Lab<Args, Seen>>())
    return {
      run: (args) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const lab = yield* fresh
            // From here on it hears of every cable that someone moves. Those that are out by now, it has yet to.
            yield* Ref.set(current, Option.some(lab))
            yield* Effect.forEach(yield* Ref.get(out), (server) => lab.move(server, false), { discard: true })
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
    } satisfies Lab<Args, Seen, Failure>
  })
