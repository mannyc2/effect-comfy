import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Bytes, Context, Effect, Formatter, Layer, Redacted, String } from "effect"
import { HttpBody, HttpClient, HttpClientRequest } from "effect/http"
import { RpcSerialization } from "effect/rpc"
import { ComfyClient, ComfyConnection, ComfyError, ComfyHost, ComfySchema } from "../src/index.ts"
import { FakeComfy } from "../src/testing/index.ts"
import { FakeComfyNode, hostThrough } from "./FakeComfyNode.ts"

const workflow = {
  "3": { class_type: "KSampler", inputs: { seed: 1 } },
  "9": { class_type: "SaveImage", inputs: { images: ["3", 0] } }
}

const roundTripBinary = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const uploaded = yield* comfy("UploadImage", {
    image: FakeComfy.imageBytes,
    filename: "binary.png"
  })
  const downloaded = yield* comfy("GetImage", uploaded)
  assert.isTrue(Bytes.Equivalence(downloaded, FakeComfy.imageBytes))
  const stats = yield* comfy("GetSystemStats", undefined)
  assert.strictEqual(stats.system.os, "posix")
})

layer(FakeComfyNode, { buildPerTest: true })("ComfyHost HTTP routes and serialization", (it) => {
  it.effect("serves /images/:filename behind bearer token or cookie auth", () =>
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const imageUrl = new URL(`/images/${FakeComfy.outputImage.filename}`, baseUrl)

      // No auth -> 401
      const unauth = yield* http.get(imageUrl)
      assert.strictEqual(unauth.status, 401)

      // Wrong token -> 401
      const wrong = yield* http.execute(
        HttpClientRequest.get(imageUrl).pipe(HttpClientRequest.setHeader("authorization", "Bearer wrong"))
      )
      assert.strictEqual(wrong.status, 401)

      // Valid bearer token -> 200 PNG bytes
      const withBearer = yield* http.execute(
        HttpClientRequest.get(imageUrl).pipe(
          HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(FakeComfy.token)}`)
        )
      )
      assert.strictEqual(withBearer.status, 200)
      assert.strictEqual(withBearer.headers["content-type"], "image/png")
      assert.strictEqual(withBearer.headers["x-content-type-options"], "nosniff")
      assert.isTrue(Bytes.Equivalence(new Uint8Array(yield* withBearer.arrayBuffer), FakeComfy.imageBytes))

      // Valid cookie (for browser <img> tags) -> 200 PNG bytes
      const withCookie = yield* http.execute(
        HttpClientRequest.get(imageUrl).pipe(
          HttpClientRequest.setHeader(
            "cookie",
            `other=1; ${ComfyHost.defaultCookieName}=${Redacted.value(FakeComfy.token)}`
          )
        )
      )
      assert.strictEqual(withCookie.status, 200)
      assert.isTrue(Bytes.Equivalence(new Uint8Array(yield* withCookie.arrayBuffer), FakeComfy.imageBytes))

      // Invalid folder type -> 400
      const badType = yield* http.execute(
        HttpClientRequest.get(new URL(`/images/${FakeComfy.outputImage.filename}?type=nope`, baseUrl)).pipe(
          HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(FakeComfy.token)}`)
        )
      )
      assert.strictEqual(badType.status, 400)

      // Missing image -> 404
      const missing = yield* http.execute(
        HttpClientRequest.get(new URL("/images/missing.png", baseUrl)).pipe(
          HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(FakeComfy.token)}`)
        )
      )
      assert.strictEqual(missing.status, 404)

      // Thumbnail resizing & channel extraction -> 200 JPEG
      const resized = yield* http.execute(
        HttpClientRequest.get(new URL(`/images/${FakeComfy.outputImage.filename}?res=256&channel=rgb`, baseUrl)).pipe(
          HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(FakeComfy.token)}`)
        )
      )
      assert.strictEqual(resized.status, 200)
      assert.strictEqual(resized.headers["content-type"], "image/jpeg")
      assert.isTrue(Bytes.Equivalence(new Uint8Array(yield* resized.arrayBuffer), FakeComfy.previewBytes))

      // Invalid res / channel -> 400
      for (const query of ["res=16", "res=2048", "res=wide", "channel=cmyk"]) {
        const invalid = yield* http.execute(
          HttpClientRequest.get(new URL(`/images/${FakeComfy.outputImage.filename}?${query}`, baseUrl)).pipe(
            HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(FakeComfy.token)}`)
          )
        )
        assert.strictEqual(invalid.status, 400)
      }
    })
  )

  it.effect("serves /previews/:promptId from live previews seen by the host", () =>
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const hostUrl = yield* FakeComfy.hostUrl
      const promptId = yield* ComfySchema.randomPromptId
      const previewUrl = new URL(`/previews/${promptId}`, baseUrl)

      // Unauthenticated -> 401
      const unauth = yield* http.get(previewUrl)
      assert.strictEqual(unauth.status, 401)

      // Before any preview arrives -> 404
      const before = yield* http.execute(
        HttpClientRequest.get(previewUrl).pipe(
          HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(FakeComfy.token)}`)
        )
      )
      assert.strictEqual(before.status, 404)

      // Run a prompt through the host (even with previews: false on RPC, the host caches ComfyUI's preview frame)
      const remote = yield* Layer.build(ComfyClient.layerRemote({ url: hostUrl, token: FakeComfy.token }))
      const comfy = Context.get(remote, ComfyClient.ComfyClient)
      yield* ComfySchema.outputsOf(comfy("Run", { workflow, promptId, previews: false }))

      const after = yield* http.execute(
        HttpClientRequest.get(previewUrl).pipe(
          HttpClientRequest.setHeader("cookie", `${ComfyHost.defaultCookieName}=${Redacted.value(FakeComfy.token)}`)
        )
      )
      assert.strictEqual(after.status, 200)
      assert.strictEqual(after.headers["content-type"], "image/jpeg")
      assert.strictEqual(after.headers["cache-control"], "no-store")
      assert.isTrue(Bytes.Equivalence(new Uint8Array(yield* after.arrayBuffer), FakeComfy.previewBytes))
    })
  )

  it.effect("supports RpcSerialization.layerSchemaBinary on ComfyHost and layerRemote", () =>
    Effect.gen(function* () {
      const connection = yield* ComfyConnection.ComfyConnection
      const binaryToken = Redacted.make("binary-secret")
      const binaryHost = hostThrough(Layer.succeed(ComfyConnection.ComfyConnection, connection), {
        token: binaryToken,
        serialization: RpcSerialization.layerSchemaBinary()
      })
      const hostContext = yield* Layer.build(binaryHost)
      const liveUrl = yield* FakeComfy.hostUrl.pipe(Effect.provide(hostContext))
      const clientContext = yield* Layer.build(
        ComfyClient.layerRemote({
          url: liveUrl,
          token: binaryToken,
          serialization: RpcSerialization.layerSchemaBinary()
        }).pipe(Layer.provide(NodeSocket.layerWebSocketConstructor))
      )
      yield* roundTripBinary.pipe(Effect.provide(clientContext))
    }).pipe(Effect.scoped)
  )

  it.effect("authenticates browser /rpc WebSockets with session cookies and blocks cross-origin CSWSH", () =>
    Effect.gen(function* () {
      const connection = yield* ComfyConnection.ComfyConnection
      const http = yield* HttpClient.HttpClient
      const secret = Redacted.make("browser-secret")
      const hostCtx = yield* Layer.build(
        hostThrough(Layer.succeed(ComfyConnection.ComfyConnection, connection), {
          token: secret,
          allowedOrigins: ["https://studio.example"]
        })
      )
      const wsUrl = yield* FakeComfy.hostUrl.pipe(Effect.provide(hostCtx))
      const httpOrigin = new URL(String.replace(/^ws/, "http")(wsUrl)).origin
      const cookie = `${ComfyHost.defaultCookieName}=${Redacted.value(secret)}`

      // Same-origin browser WebSocket authenticates with the session cookie alone.
      const sameOrigin = yield* Layer.build(
        ComfyClient.layerRemote({
          url: wsUrl,
          headers: { cookie, origin: httpOrigin }
        }).pipe(Layer.provide(NodeSocket.layerWebSocketConstructor))
      )
      const stats = yield* Effect.flatMap(ComfyClient.ComfyClient, (comfy) => comfy("GetSystemStats", undefined)).pipe(
        Effect.provide(sameOrigin)
      )
      assert.strictEqual(stats.system.os, "posix")

      // Explicitly allowed cross-origin browser WebSocket succeeds too.
      const allowedOrigin = yield* Layer.build(
        ComfyClient.layerRemote({
          url: wsUrl,
          headers: { cookie, origin: "https://studio.example" }
        }).pipe(Layer.provide(NodeSocket.layerWebSocketConstructor))
      )
      const statsAllowed = yield* Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
        comfy("GetSystemStats", undefined)
      ).pipe(Effect.provide(allowedOrigin))
      assert.strictEqual(statsAllowed.system.os, "posix")

      // Disallowed cross-origin request is rejected with HTTP 403 before WebSocket upgrade.
      const rpcHttpUrl = new URL(String.replace(/^ws/, "http")(wsUrl))
      const evil = yield* http.execute(
        HttpClientRequest.get(rpcHttpUrl).pipe(
          HttpClientRequest.setHeader("origin", "https://evil.example"),
          HttpClientRequest.setHeader("cookie", cookie)
        )
      )
      assert.strictEqual(evil.status, 403)

      // cookieAuth: false refuses cookie-authenticated /rpc WebSockets while keeping Bearer working.
      const noCookieCtx = yield* Layer.build(
        hostThrough(Layer.succeed(ComfyConnection.ComfyConnection, connection), {
          token: secret,
          cookieAuth: false
        })
      )
      const noCookieUrl = yield* FakeComfy.hostUrl.pipe(Effect.provide(noCookieCtx))
      const noCookieOrigin = new URL(String.replace(/^ws/, "http")(noCookieUrl)).origin
      const cookieClient = yield* Layer.build(
        ComfyClient.layerRemote({
          url: noCookieUrl,
          headers: { cookie, origin: noCookieOrigin }
        }).pipe(Layer.provide(NodeSocket.layerWebSocketConstructor))
      )
      const rejected = yield* Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
        comfy("GetSystemStats", undefined)
      ).pipe(Effect.provide(cookieClient), Effect.flip)
      assert.instanceOf(rejected, ComfyError.ComfyRequestError)
      assert.strictEqual(rejected.status, 401)
    }).pipe(Effect.scoped)
  )

  it.effect(
    "serves RPC over HTTP (protocol: 'http') with ComfyClient.layerRemoteHttp and sessionPath login/logout",
    () =>
      Effect.gen(function* () {
        const connection = yield* ComfyConnection.ComfyConnection
        const http = yield* HttpClient.HttpClient
        const secret = Redacted.make("http-rpc-secret")
        const hostCtx = yield* Layer.build(
          hostThrough(Layer.succeed(ComfyConnection.ComfyConnection, connection), {
            token: secret,
            protocol: "http",
            sessionPath: "/session"
          })
        )
        const wsUrl = yield* FakeComfy.hostUrl.pipe(Effect.provide(hostCtx))
        const rpcHttpUrl = String.replace(/^ws/, "http")(wsUrl)
        const baseOrigin = new URL(rpcHttpUrl).origin
        const sessionUrl = new URL("/session", baseOrigin)

        // Wrong token on POST /session -> 401 and no cookie
        const badLogin = yield* http.execute(
          HttpClientRequest.post(sessionUrl).pipe(
            HttpClientRequest.setHeader("origin", baseOrigin),
            HttpClientRequest.setBody(HttpBody.jsonUnsafe({ token: "wrong" }))
          )
        )
        assert.strictEqual(badLogin.status, 401)
        assert.isUndefined(badLogin.headers["set-cookie"])

        // Disallowed cross-origin POST /session -> 403
        const evilLogin = yield* http.execute(
          HttpClientRequest.post(sessionUrl).pipe(
            HttpClientRequest.setHeader("origin", "https://evil.example"),
            HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(secret)}`)
          )
        )
        assert.strictEqual(evilLogin.status, 403)

        // Valid POST /session (via JSON token) sets HttpOnly SameSite=Strict cookie
        const goodLogin = yield* http.execute(
          HttpClientRequest.post(sessionUrl).pipe(
            HttpClientRequest.setHeader("origin", baseOrigin),
            HttpClientRequest.setBody(HttpBody.jsonUnsafe({ token: Redacted.value(secret) }))
          )
        )
        assert.strictEqual(goodLogin.status, 204)
        const setCookie = goodLogin.headers["set-cookie"] ?? ""
        assert.include(setCookie, `${ComfyHost.defaultCookieName}=${Redacted.value(secret)}`)
        assert.include(setCookie, "HttpOnly")
        assert.include(setCookie, "SameSite=Strict")
        assert.include(setCookie, "Path=/")

        // Unary + streaming RPCs over HTTP using the cookie (and Bearer)
        const httpClient = yield* Layer.build(
          ComfyClient.layerRemoteHttp({
            url: rpcHttpUrl,
            headers: {
              cookie: `${ComfyHost.defaultCookieName}=${Redacted.value(secret)}`,
              origin: baseOrigin
            }
          })
        )
        const stats = yield* Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
          comfy("GetSystemStats", undefined)
        ).pipe(Effect.provide(httpClient))
        assert.strictEqual(stats.system.os, "posix")

        const outputs = yield* Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
          ComfySchema.outputsOf(comfy("Run", { workflow }))
        ).pipe(Effect.provide(httpClient))
        assert.deepStrictEqual(ComfySchema.imagesOf(outputs), [FakeComfy.outputImage])

        // Cross-origin POST /rpc rejected with 403
        const evilRpc = yield* http.execute(
          HttpClientRequest.post(rpcHttpUrl).pipe(
            HttpClientRequest.setHeader("origin", "https://evil.example"),
            HttpClientRequest.setHeader("cookie", `${ComfyHost.defaultCookieName}=${Redacted.value(secret)}`)
          )
        )
        assert.strictEqual(evilRpc.status, 403)

        // DELETE /session expires the cookie
        const logout = yield* http.execute(
          HttpClientRequest.delete(sessionUrl).pipe(HttpClientRequest.setHeader("origin", baseOrigin))
        )
        assert.strictEqual(logout.status, 204)
        assert.include(logout.headers["set-cookie"] ?? "", "Max-Age=0")
      }).pipe(Effect.scoped)
  )

  it.effect("scrubs Python tracebacks from GetJob and GetHistoryV2 across ComfyHost", () =>
    Effect.gen(function* () {
      const hostUrl = yield* FakeComfy.hostUrl
      const remote = yield* Layer.build(ComfyClient.layerRemote({ url: hostUrl, token: FakeComfy.token }))
      const comfy = Context.get(remote, ComfyClient.ComfyClient)
      const failId = yield* ComfySchema.randomPromptId
      const boomWorkflow = {
        "3": { class_type: "Fails", inputs: { seed: 1 } },
        "9": { class_type: "SaveImage", inputs: { images: ["3", 0] } }
      }
      yield* Effect.flip(ComfySchema.outputsOf(comfy("Run", { workflow: boomWorkflow, promptId: failId })))

      const job = yield* comfy("GetJob", { jobId: failId })
      assert.strictEqual(job.status, "failed")
      assert.isUndefined(job.executionError?.traceback)
      assert.notInclude(Formatter.formatJson(job), "File ...")

      const h2 = yield* comfy("GetHistoryV2", { promptId: failId })
      assert.strictEqual(h2.length, 1)
      assert.notInclude(Formatter.formatJson(h2), "File ...")
    }).pipe(Effect.scoped)
  )
})
