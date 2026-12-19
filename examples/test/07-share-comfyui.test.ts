import { NodeHttpServer } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Context, Effect, Layer, Redacted } from "effect"
import { FetchHttpClient, HttpServer } from "effect/http"
import { NodeSocket } from "@effect/platform-node"
import { ComfyClient, ComfyError } from "effect-comfy"
import { hostRoutes } from "../src/07-share-comfyui.ts"
import { report } from "../src/07-share-comfyui-client.ts"
import { FakeComfy, FakeComfyLive } from "./fake.ts"

// The example's host, on its own server at a free port, in front of the
// fake ComfyUI. Succeeds with the host's RPC URL.
const startHost = Effect.gen(function* () {
  const context = yield* Layer.build(
    hostRoutes(FakeComfy.token).pipe(Layer.provideMerge(Layer.fresh(NodeHttpServer.layerTest)))
  )
  const address = Context.get(context, HttpServer.HttpServer).address
  return "port" in address ? `ws://127.0.0.1:${address.port}/rpc` : yield* Effect.die("not on TCP")
})

// The example client's report, through the host at `url` with `token`, wired
// as the example wires it.
const reportVia = (url: string, token: Redacted.Redacted) =>
  Effect.gen(function* () {
    const client = yield* Layer.build(
      ComfyClient.layerRemote({ url, token }).pipe(
        Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor])
      )
    )
    return yield* Effect.provideContext(report, client)
  })

layer(FakeComfyLive, { buildPerTest: true })("07-share-comfyui", (it) => {
  it.effect("calls ComfyUI through the host, with the token", () =>
    Effect.gen(function* () {
      const url = yield* startHost
      const { stats, checkpoints } = yield* reportVia(url, FakeComfy.token)
      assert.strictEqual(stats.system.comfyui_version, FakeComfy.systemStats.system.comfyui_version)
      assert.include(checkpoints, "sd_xl_base_1.0.safetensors")
    }).pipe(Effect.scoped)
  )

  it.effect("is refused with a 401 when the token is wrong", () =>
    Effect.gen(function* () {
      const url = yield* startHost
      const error = yield* Effect.flip(reportVia(url, Redacted.make("guess")))
      assert.instanceOf(error, ComfyError.ComfyRequestError)
      assert.strictEqual(error.status, 401)
    }).pipe(Effect.scoped)
  )

  it.effect("fails with ComfyUnreachable when no host answers", () =>
    Effect.gen(function* () {
      // A port that nothing listens on: the host's own, after it stopped.
      const url = yield* Effect.scoped(startHost)
      const error = yield* Effect.flip(reportVia(url, FakeComfy.token))
      assert.instanceOf(error.reason, ComfyError.ComfyUnreachable)
    }).pipe(Effect.scoped)
  )
})
