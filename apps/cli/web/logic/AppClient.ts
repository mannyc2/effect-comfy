/** The calls to the server, over the page's one WebSocket. */
import { Context, Effect, Layer } from "effect"
import { RpcClient, type RpcClientError, type RpcGroup, RpcSerialization } from "effect/rpc"
import { Socket } from "effect/socket"
import { AppRpcs } from "../../src/app/contract/AppRpcs.ts"

export class AppClient extends Context.Service<
  AppClient,
  RpcClient.RpcClient<RpcGroup.Rpcs<typeof AppRpcs>, RpcClientError.RpcClientError>
>()("comfy/app/AppClient") {}

/** `url` is the address of `/rpc`, with `ws:` or `wss:`. */
export const layer = (url: string): Layer.Layer<AppClient, never, Socket.WebSocketConstructor> =>
  Layer.effect(AppClient, RpcClient.make(AppRpcs)).pipe(
    Layer.provide(RpcClient.layerProtocolSocket({ retryTransientErrors: true })),
    Layer.provide([Socket.layerWebSocket(url), RpcSerialization.layerJson])
  )

/** What an error says, for a person. */
export const messageOf = (error: { readonly _tag: string; readonly message?: string }): string =>
  error._tag === "RpcClientError"
    ? "The program behind this page does not answer. Runs go on without it."
    : (error.message ?? error._tag)

export type Failure = Effect.Error<ReturnType<AppClient["Service"]["GetApp"]>>
