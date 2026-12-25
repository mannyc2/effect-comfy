import { Deferred, Effect, Fiber } from "effect"

/**
 * Runs this when it is first asked for, and gives everyone what came of it.
 * Someone who leaves before that, as with a click that another one replaces,
 * doesn't stop it for those who come after.
 */
export const once = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  Effect.flatMap(Deferred.make<void>(), (asked) =>
    Effect.map(Effect.forkScoped(Effect.andThen(Deferred.await(asked), self)), (fiber) =>
      Effect.andThen(Deferred.succeed(asked, undefined), Fiber.join(fiber))
    )
  )
