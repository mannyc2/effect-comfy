import { NodeHttpServer, NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Bytes, Effect, Layer, Redacted, String } from "effect"
import { Cookies, HttpClient, HttpClientRequest, HttpRouter } from "effect/http"
import { ComfyClient, ComfyConnection, ComfyHost } from "effect-comfy"
import { FakeComfy } from "effect-comfy/testing"
import { layerServer } from "../src/index.ts"

const FakeBackend = FakeComfy.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(NodeHttpServer.layerTest, NodeSocket.layerWebSocketConstructor))
)

layer(FakeBackend, { buildPerTest: true })("layerServer: SSR pages + ComfyHost on one HttpRouter", (it) => {
  it.effect("serves SSR HTML at / and /system, auth-gated /images, and /rpc WebSocket from one server", () =>
    Effect.gen(function* () {
      const connection = yield* ComfyConnection.ComfyConnection

      // `Layer.fresh` starts a dedicated test server distinct from FakeComfy's
      // own memoized `NodeHttpServer.layerTest`.
      const served = yield* Layer.build(
        HttpRouter.serve(layerServer({ token: FakeComfy.token, cookieAuth: true, sessionPath: "/session" }), {
          disableListenLog: true,
          disableLogger: true
        }).pipe(
          Layer.provide(Layer.succeed(ComfyConnection.ComfyConnection, connection)),
          Layer.provideMerge(Layer.fresh(NodeHttpServer.layerTest))
        )
      )

      const hostUrl = yield* FakeComfy.hostUrl.pipe(Effect.provide(served))
      const http = yield* Effect.service(HttpClient.HttpClient).pipe(Effect.provide(served))

      // 1. SSR HTML at /
      const home = yield* http.get("/")
      assert.strictEqual(home.status, 200)
      const homeHtml = yield* home.text
      assert.include(homeHtml, "effect-comfy console")
      assert.include(homeHtml, "0 running, 0 pending")
      assert.include(homeHtml, '<script type="application/json" id="state">')

      // 2. SSR HTML at /system
      const system = yield* http.get("/system")
      assert.strictEqual(system.status, 200)
      const systemHtml = yield* system.text
      assert.include(systemHtml, "OS: posix")

      // 3. Unknown page -> 404
      const missing = yield* http.get("/does-not-exist")
      assert.strictEqual(missing.status, 404)

      // 4. Auth-gated /images proxy on the exact same router
      const unauthImage = yield* http.get(`/images/${FakeComfy.outputImage.filename}`)
      assert.strictEqual(unauthImage.status, 401)

      const authImage = yield* http.execute(
        HttpClientRequest.get(`/images/${FakeComfy.outputImage.filename}`).pipe(
          HttpClientRequest.setHeader("cookie", `${ComfyHost.defaultCookieName}=${Redacted.value(FakeComfy.token)}`)
        )
      )
      assert.strictEqual(authImage.status, 200)
      assert.isTrue(Bytes.Equivalence(new Uint8Array(yield* authImage.arrayBuffer), FakeComfy.imageBytes))

      // 5. Remote RPC WebSocket on the exact same router (Bearer token)
      const remoteClient = yield* Layer.build(
        ComfyClient.layerRemote({ url: hostUrl, token: FakeComfy.token }).pipe(
          Layer.provide(NodeSocket.layerWebSocketConstructor)
        )
      )
      const stats = yield* Effect.flatMap(ComfyClient.ComfyClient, (comfy) => comfy("GetSystemStats", undefined)).pipe(
        Effect.provide(remoteClient)
      )
      assert.strictEqual(stats.system.os, "posix")

      // 6. Browser-style cookie-authenticated /rpc WebSocket (same-origin allowed, cross-origin rejected with 403),
      // with the session cookie that POST /session sets
      const httpOrigin = new URL(String.replace(hostUrl, /^ws/, "http")).origin
      const login = yield* http.execute(
        HttpClientRequest.post("/session").pipe(
          HttpClientRequest.setHeader("origin", httpOrigin),
          HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(FakeComfy.token)}`)
        )
      )
      assert.strictEqual(login.status, 204)
      const cookie = Cookies.toCookieHeader(login.cookies)
      const browserClient = yield* Layer.build(
        ComfyClient.layerRemote({
          url: hostUrl,
          headers: { cookie, origin: httpOrigin }
        }).pipe(Layer.provide(NodeSocket.layerWebSocketConstructor))
      )
      const browserStats = yield* Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
        comfy("GetSystemStats", undefined)
      ).pipe(Effect.provide(browserClient))
      assert.strictEqual(browserStats.system.os, "posix")

      const crossOrigin = yield* http.execute(
        HttpClientRequest.get("/rpc").pipe(
          HttpClientRequest.setHeader("origin", "https://evil.example"),
          HttpClientRequest.setHeader("cookie", cookie)
        )
      )
      assert.strictEqual(crossOrigin.status, 403)
    })
  )
})
