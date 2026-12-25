import { Effect, Exit, Fiber, Option, SynchronizedRef } from "effect"

const hasFailed = <A, E>(fiber: Fiber.Fiber<A, E>): boolean => {
  const exit = fiber.pollUnsafe()
  return exit !== undefined && Exit.isFailure(exit)
}

/**
 * Runs this when it is first asked for, and gives everyone what came of it.
 * Someone who leaves before that, as with a click that another one replaces,
 * doesn't stop it for those who come after. If it failed, whoever asks next
 * tries again.
 */
export const once = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  Effect.map(
    Effect.all([Effect.scope, Effect.context<R>(), SynchronizedRef.make(Option.none<Fiber.Fiber<A, E>>())]),
    ([scope, context, running]) => {
      const start = Effect.forkIn(Effect.provideContext(self, context), scope)
      return Effect.flatMap(
        SynchronizedRef.modifyEffect(running, (last) =>
          Option.isSome(last) && !hasFailed(last.value)
            ? Effect.succeed([last.value, last])
            : Effect.map(start, (fiber) => [fiber, Option.some(fiber)])
        ),
        (fiber) => Fiber.join(fiber)
      )
    }
  )
