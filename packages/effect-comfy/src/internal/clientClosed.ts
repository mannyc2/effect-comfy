/**
 * What a client says when it is called after its layer closed. An RPC client
 * ends such a call as if its caller had been interrupted, which no error
 * handler sees and which says nothing.
 */
import { Effect, MutableRef, Schema, type Scope, Stream } from "effect"
import type { Rpc, RpcClient } from "effect/rpc"
import { type CallError, erase, flatClient } from "./erasedRpc.ts"

/**
 * A client was called after the layer or the scope that made it had closed: a
 * mistake in the program, so the call dies with it.
 */
export class ClientClosed extends Schema.TaggedError<ClientClosed, { readonly brand: unique symbol }>()(
  "ClientClosed",
  {}
) {
  override get message(): string {
    return "This client was called after the layer or the scope that made it had closed. Make the call inside of it: provide the layer to the whole program, not to the effect that takes the client out of it"
  }
}

/** The client that `making` makes, whose calls die with `ClientClosed` once the scope it is made in has closed. */
export const whileOpen = Effect.fnUntraced(function* <Rpcs extends Rpc.Any, E, R>(
  making: Effect.Effect<RpcClient.RpcClient.Flat<Rpcs, E>, never, R>
): Effect.fn.Return<RpcClient.RpcClient.Flat<Rpcs, E>, never, R | Scope.Scope> {
  const client = yield* making
  const closed = MutableRef.make(false)
  yield* Effect.addFinalizer(() => Effect.sync(() => MutableRef.set(closed, true)))
  const call = erase(client)
  return flatClient<Rpcs, E>((tag, payload, options) => {
    const result = call(tag, payload, options)
    return Stream.isStream(result)
      ? Stream.suspend((): Stream.Stream<unknown, CallError<Rpcs> | E> =>
          MutableRef.get(closed) ? Stream.die(new ClientClosed()) : result
        )
      : Effect.suspend((): Effect.Effect<unknown, CallError<Rpcs> | E> =>
          MutableRef.get(closed) ? Effect.die(new ClientClosed()) : result
        )
  })
})
