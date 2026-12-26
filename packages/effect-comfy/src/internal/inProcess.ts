/**
 * A client wired straight to a group's handlers in this process, through
 * the RPC client and server without serializing anything. Requests, stream
 * chunks, acknowledgements, interrupts, headers and middleware all go through
 * the normal machinery, so the client behaves as a remote one would.
 *
 * This is the wiring `RpcTest.makeClient` wraps; production code builds it
 * here so it does not depend on a module made for tests.
 */
import { Deferred, Effect, type Scope } from "effect"
import { type Rpc, RpcClient, type RpcGroup, type RpcMessage, RpcServer } from "effect/rpc"
import { whileOpen } from "./clientClosed.ts"

/** A flat client for `group`, served by the handlers in the context. */
export const makeClient = Effect.fnUntraced(function* <Rpcs extends Rpc.Any>(
  group: RpcGroup.RpcGroup<Rpcs>
): Effect.fn.Return<
  RpcClient.RpcClient.Flat<Rpcs>,
  never,
  Scope.Scope | Rpc.ToHandler<Rpcs> | Rpc.Middleware<Rpcs> | Rpc.MiddlewareClient<Rpcs>
> {
  // The server answers only what the client sent, so the client always exists
  // by the time a response is delivered; the Deferred only breaks the cycle.
  const toClient = yield* Deferred.make<(message: RpcMessage.FromServer<Rpcs>) => Effect.Effect<void>>()
  const server = yield* RpcServer.makeNoSerialization(group, {
    onFromServer: (response) => Effect.flatMap(Deferred.await(toClient), (write) => write(response)),
    // Otherwise a defect in one call is sent to the whole client, which fails
    // every other call in flight, the streams it follows included.
    disableFatalDefects: true
  })
  const { client, write } = yield* RpcClient.makeNoSerialization(group, {
    supportsAck: true,
    flatten: true,
    onFromClient: ({ message }) => server.write(0, message)
  })
  yield* Deferred.succeed(toClient, write)
  return yield* whileOpen(Effect.succeed(client))
})
