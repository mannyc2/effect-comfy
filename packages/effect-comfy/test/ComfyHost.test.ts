import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Bytes, Context, Effect, Formatter, Layer, Option, Redacted, Stream, String } from "effect"
import { Headers, HttpBody, HttpClient, HttpClientRequest } from "effect/http"
import { RpcClient, RpcSerialization } from "effect/rpc"
import { ComfyClient, ComfyConnection, ComfyError, ComfyHost, ComfySchema, RpcGuards } from "../src/index.ts"
import * as Png from "../src/testing/internal/png.ts"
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

      // One channel, written anew by ComfyUI as a PNG -> 200
      const colors = yield* http.execute(
        HttpClientRequest.get(new URL(`/images/${FakeComfy.outputImage.filename}?channel=rgb`, baseUrl)).pipe(
          HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(FakeComfy.token)}`)
        )
      )
      assert.strictEqual(colors.status, 200)
      assert.strictEqual(colors.headers["content-type"], "image/png")
      const decoded = yield* Png.decode(new Uint8Array(yield* colors.arrayBuffer))
      assert.deepStrictEqual(
        Option.map(decoded, (image) => [image.mode, [...image.samples]]),
        Option.some(["RGB", [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]])
      )

      // A channel ComfyUI does not make -> 400
      for (const query of ["channel=alpha", "channel=cmyk"]) {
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
      const httpOrigin = new URL(String.replace(wsUrl, /^ws/, "http")).origin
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
      const rpcHttpUrl = new URL(String.replace(wsUrl, /^ws/, "http"))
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
      const noCookieOrigin = new URL(String.replace(noCookieUrl, /^ws/, "http")).origin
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
        const rpcHttpUrl = String.replace(wsUrl, /^ws/, "http")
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

  it.effect("scrubs Python tracebacks from GetJob and ListJobs across ComfyHost", () =>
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

      const failed = yield* comfy("ListJobs", { status: ["failed"] })
      assert.strictEqual(failed.jobs.length, 1)
      assert.notInclude(Formatter.formatJson(failed), "File ...")
    }).pipe(Effect.scoped)
  )

  it.effect("mounts /healthz and /readyz when healthEndpoints: true and leaves them off by default", () =>
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient
      const connection = yield* ComfyConnection.ComfyConnection

      // Default single-backend host does not expose /healthz.
      const defaultHealth = yield* http.get(new URL("/healthz", connection.baseUrl))
      assert.strictEqual(defaultHealth.status, 404)

      const secret = Redacted.make("health-secret")
      const hostCtx = yield* Layer.build(
        hostThrough(Layer.succeed(ComfyConnection.ComfyConnection, connection), {
          token: secret,
          healthEndpoints: true
        })
      )
      const wsUrl = yield* FakeComfy.hostUrl.pipe(Effect.provide(hostCtx))
      const httpBase = new URL(String.replace(wsUrl, /^ws/, "http")).origin

      const health = yield* http.get(`${httpBase}/healthz`)
      assert.strictEqual(health.status, 200)
      assert.deepStrictEqual(yield* health.json, { status: "ok", backends: 1 })

      const ready = yield* http.get(`${httpBase}/readyz`)
      assert.strictEqual(ready.status, 200)
      assert.deepStrictEqual(yield* ready.json, { status: "ready", ready: 1, total: 1 })

      // A connection whose WebSocket gave up reports 503 ProblemDetails on /readyz.
      const gaveUpConnection = {
        ...connection,
        state: Stream.make(ComfyConnection.ConnectionState.cases.GaveUp.make({}))
      }
      const unreadyCtx = yield* Layer.build(
        hostThrough(Layer.succeed(ComfyConnection.ComfyConnection, gaveUpConnection), {
          token: secret,
          healthEndpoints: true
        })
      )
      const unreadyWsUrl = yield* FakeComfy.hostUrl.pipe(Effect.provide(unreadyCtx))
      const unreadyBase = new URL(String.replace(unreadyWsUrl, /^ws/, "http")).origin
      const unready = yield* http.get(`${unreadyBase}/readyz`)
      assert.strictEqual(unready.status, 503)
    }).pipe(Effect.scoped)
  )

  it.effect("enforces optional RpcGuards.layerRateLimit on ComfyHost and maps RateLimited to 429", () =>
    Effect.gen(function* () {
      const connection = yield* ComfyConnection.ComfyConnection
      const secret = Redacted.make("rate-secret")
      const hostCtx = yield* Layer.build(
        hostThrough(Layer.succeed(ComfyConnection.ComfyConnection, connection), { token: secret }).pipe(
          Layer.provide(RpcGuards.layerRateLimit({ limit: 1, window: "1 minute", procedures: ["GetSystemStats"] }))
        )
      )
      const wsUrl = yield* FakeComfy.hostUrl.pipe(Effect.provide(hostCtx))
      const remote = yield* Layer.build(ComfyClient.layerRemote({ url: wsUrl, token: secret }))
      const comfy = Context.get(remote, ComfyClient.ComfyClient)

      const first = yield* comfy("GetSystemStats", undefined)
      assert.strictEqual(first.system.os, "posix")

      const limited = yield* Effect.flip(comfy("GetSystemStats", undefined))
      assert.instanceOf(limited, ComfyError.ComfyRequestError)
      assert.strictEqual(limited.status, 429)
      assert.isTrue(ComfyError.isTransient(limited))

      // Unlisted procedure is not throttled.
      const folders = yield* comfy("ListModelFolders", undefined)
      assert.isAbove(folders.length, 0)
    }).pipe(Effect.scoped)
  )

  it.effect(
    "ComfyClient.withHeaders merges headers on both Effect and Stream, and ComfyError.isTransient classifies errors",
    () =>
      Effect.gen(function* () {
        const readHeader = Effect.map(RpcClient.CurrentHeaders, (headers) => Headers.get(headers, "x-tenant"))
        assert.deepStrictEqual(
          yield* readHeader.pipe(ComfyClient.withHeaders({ "x-tenant": "studio-a" })),
          Option.some("studio-a")
        )
        const streamHeaders = yield* Stream.fromEffect(readHeader).pipe(
          ComfyClient.withHeaders({ "x-tenant": "studio-b" }),
          Stream.runCollect
        )
        assert.deepStrictEqual(streamHeaders, [Option.some("studio-b")])

        assert.isTrue(
          ComfyError.isTransient(new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) }))
        )
        assert.isTrue(
          ComfyError.isTransient(
            new ComfyError.ComfyRequestError({ reason: new ComfyError.ErrorStatus({ status: 503, message: "busy" }) })
          )
        )
        assert.isFalse(
          ComfyError.isTransient(
            new ComfyError.ComfyRequestError({
              reason: new ComfyError.ErrorStatus({ status: 404, message: "missing" })
            })
          )
        )
        assert.isFalse(
          ComfyError.isTransient(
            new ComfyError.ComfyRequestError({
              reason: new ComfyError.InvalidAnswer({ status: 200, message: "bad json" })
            })
          )
        )
      })
  )
})
