/** What a client says when it is called after the layer that made it closed. */
import { assert, describe, layer } from "@effect/vitest"
import { Cause, Context, Effect, Layer, Schema, Stream } from "effect"
import { ClusterControl } from "../src/host/index.ts"
import { ComfyClient } from "../src/index.ts"
import { ComfyBackends, ComfyPool } from "../src/pool/index.ts"
import { FakeComfyNode } from "./FakeComfyNode.ts"

const nobody = { url: "http://127.0.0.1:9/rpc" }
const nobodysSocket = { url: "ws://127.0.0.1:9/rpc" }
const pool = Layer.provide(
  Layer.merge(ComfyPool.layerClient(), ClusterControl.layer),
  ComfyBackends.layerFromConnection()
)

const isClosed = Schema.is(ComfyClient.ClientClosed)

/** What a call dies with, or how it ended when it does not. */
const endOf = <A, E, R>(call: Effect.Effect<A, E, R>) =>
  Effect.matchCause(call, {
    onSuccess: () => "an answer",
    onFailure: (cause) => (isClosed(Cause.squash(cause)) ? "ClientClosed" : Cause.pretty(cause))
  })

/** How a call and a stream of a client end, made after the layer that has the client closed. */
const afterClosing = <I, Client, Has, R, A, E, B, F>(
  clients: Layer.Layer<Has | I, never, R>,
  service: Context.Key<I, Client>,
  call: (client: Client) => Effect.Effect<A, E>,
  stream: (client: Client) => Stream.Stream<B, F>
) =>
  Effect.gen(function* () {
    const client = Context.get(yield* Effect.scoped(Layer.build(clients)), service)
    return [yield* endOf(call(client)), yield* endOf(Stream.runDrain(stream(client)))]
  })

const comfy = <R>(clients: Layer.Layer<ComfyClient.ComfyClient, never, R>) =>
  afterClosing(
    clients,
    ComfyClient.ComfyClient,
    (client) => client("GetQueue"),
    (client) => client("QueueStatus")
  )

const poolClient = <Has, R>(clients: Layer.Layer<Has | ComfyPool.PoolClient, never, R>) =>
  afterClosing(
    clients,
    ComfyPool.PoolClient,
    (client) => client("GetQueue"),
    (client) => client("QueueStatus")
  )

const control = <Has, R>(clients: Layer.Layer<Has | ClusterControl.ClusterControl, never, R>) =>
  afterClosing(
    clients,
    ClusterControl.ClusterControl,
    (client) => client("ListBackends"),
    (client) => client("WatchBackends")
  )

layer(FakeComfyNode)((it) => {
  describe("a client that is called after its layer closed says so", () => {
    it.effect.each<
      readonly [client: string, ends: Effect.Effect<Array<string>, never, Layer.Success<typeof FakeComfyNode>>]
    >([
      ["one in this process", comfy(ComfyClient.layerFromConnection)],
      ["one of a host over WebSocket", comfy(ComfyClient.layerRemote(nobodysSocket))],
      ["one of a host over HTTP", comfy(ComfyClient.layerRemoteHttp(nobody))],
      ["a pool's", poolClient(pool)],
      ["a pool's, of its host over WebSocket", poolClient(ComfyPool.layerRemote(nobodysSocket))],
      ["a pool's, of its host over HTTP", poolClient(ComfyPool.layerRemoteHttp(nobody))],
      ["the control of a pool", control(pool)],
      ["the control of a pool's host over WebSocket", control(ClusterControl.layerRemote(nobodysSocket))],
      ["the control of a pool's host over HTTP", control(ClusterControl.layerRemoteHttp(nobody))]
    ])("%s", ([_client, ends]) =>
      Effect.map(ends, (all) => assert.deepStrictEqual(all, ["ClientClosed", "ClientClosed"]))
    )
  })
})
