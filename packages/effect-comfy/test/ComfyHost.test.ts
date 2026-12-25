import { NodeHttpClient, NodeSocket } from "@effect/platform-node"
import { assert, expectTypeOf, layer } from "@effect/vitest"
import {
  Array,
  Bytes,
  Cause,
  Context,
  DateTime,
  Effect,
  Exit,
  Fiber,
  Formatter,
  Latch,
  Layer,
  MutableRef,
  Option,
  Queue,
  Record,
  Redacted,
  Ref,
  Schedule,
  Stream,
  String
} from "effect"
import { Cookies, Headers, HttpBody, HttpClient, HttpClientRequest, HttpRouter, HttpServerRequest } from "effect/http"
import { RpcClient, RpcSerialization } from "effect/rpc"
import { Socket } from "effect/socket"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyConnection, ComfyError, ComfyHost, ComfySchema, RpcGuards } from "../src/index.ts"
import * as Png from "../src/testing/internal/png.ts"
import { FakeComfy } from "../src/testing/index.ts"
import { FakeComfyNode, hostThrough, nodeHttpServer } from "./FakeComfyNode.ts"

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
  const streamed = yield* Stream.runCollect(comfy("GetImageStream", uploaded))
  assert.isTrue(Bytes.Equivalence(Bytes.concat(streamed), FakeComfy.imageBytes))
  const stats = yield* comfy("GetSystemStats")
  assert.strictEqual(stats.system.os, "posix")
  // The binary format holds a time in whole milliseconds, and a file's is finer.
  const [saved] = yield* comfy("ListWorkflows")
  assert.deepStrictEqual(saved?.modified, DateTime.makeUnsafe("2025-11-24T16:00:00.250Z"))
})

// Logs in at `origin`'s `/session` with `token` and returns the session cookie as a `cookie` header.
const sessionCookie = (origin: string, token: Redacted.Redacted) =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient
    const login = yield* http.execute(
      HttpClientRequest.post(new URL("/session", origin)).pipe(
        HttpClientRequest.setHeader("origin", origin),
        HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(token)}`)
      )
    )
    assert.strictEqual(login.status, 204)
    const cookie = Cookies.toCookieHeader(login.cookies)
    assert.notInclude(cookie, Redacted.value(token))
    return cookie
  })

// The http origin of the host in `context`.
const httpOriginOf = (context: Context.Context<never>) =>
  Effect.map(
    FakeComfy.hostUrl.pipe(Effect.provide(context)),
    (url) => new URL(String.replace(url, /^ws/, "http")).origin
  )

// Uploads 80 KiB through `client`, giving the failure.
const uploadTooBig = (client: Context.Context<ComfyClient.ComfyClient>) =>
  Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
    comfy("UploadImage", { image: new Uint8Array(80 * 1024), filename: "big.png" })
  ).pipe(Effect.provide(client), Effect.flip)

// A WebSocket that is closed before it opens, as when ComfyUI refuses it.
const refusedSocket: Socket.WebSocketLike = {
  readyState: 3,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  close: () => undefined,
  send: () => undefined
}

// `n` KiB of text.
const kib = (n: number) => String.repeat("a", n * 1024)

// Sends `head`, a request line and its headers, to `url`'s host over a raw TCP
// connection, then `body` without waiting for it to be written, and gives what
// the server sends until `enough` holds of it or the server closes the
// connection.
const rawExchange = (
  url: URL,
  head: ReadonlyArray<string>,
  body: string | Uint8Array,
  enough: (response: string) => boolean
) =>
  Effect.gen(function* () {
    const socket = yield* NodeSocket.makeNet({ host: url.hostname, port: Number(url.port) })
    const writer = yield* socket.writer
    const pull = yield* Socket.readerBytes(socket)
    yield* writer.write(Array.join([...head, "", ""], "\r\n"))
    // A server that answers early may close the connection before all of `body` is written.
    yield* Effect.forkScoped(Effect.option(writer.write(body)))
    const decoder = new TextDecoder()
    let response = ""
    let open = true
    while (open && !enough(response)) {
      const chunks = yield* Effect.option(pull)
      open = Option.isSome(chunks)
      for (const chunk of Option.getOrElse(chunks, () => [])) {
        response += decoder.decode(chunk, { stream: true })
      }
    }
    return response
  }).pipe(Effect.scoped)

// The status of a response's first line.
const statusOf = (response: string) => Number(String.split(response, " ")[1])

const rawStatus = (url: URL, head: ReadonlyArray<string>, body: string) =>
  Effect.map(
    rawExchange(url, head, body, (response) => String.includes(response, "\r\n")),
    (response) => statusOf(response)
  )

// POSTs to `path` at `url`'s host over a raw TCP connection, sending `sent`
// of a body declared ten times as long, and gives the response's status. The
// rest of the body never comes, so a response means the server answered
// without reading it.
const statusBeforeUploadEnds = (
  url: URL,
  path: string,
  headers: ReadonlyArray<string>,
  sent: string,
  options?: { readonly chunked?: boolean }
) => {
  const framing = options?.chunked === true ? "Transfer-Encoding: chunked" : `Content-Length: ${sent.length * 10}`
  const body = options?.chunked === true ? `${sent.length.toString(16)}\r\n${sent}\r\n` : sent
  return rawStatus(url, [`POST ${path} HTTP/1.1`, `Host: ${url.host}`, framing, ...headers], body)
}

// A request for `url` as a WebSocket, with `headers`.
const upgradeHead = (url: URL, headers: ReadonlyArray<string>) => [
  `GET ${url.pathname} HTTP/1.1`,
  `Host: ${url.host}`,
  "Connection: Upgrade",
  "Upgrade: websocket",
  "Sec-WebSocket-Version: 13",
  "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
  ...headers
]

// Asks for `url` as a WebSocket over a raw TCP connection, with `headers`, and
// gives the response's status: 101 when the host upgrades the connection.
const upgradeStatus = (url: URL, headers: ReadonlyArray<string>) => rawStatus(url, upgradeHead(url, headers), "")

// Whether a response carries an RPC call's answer.
const answered = (response: string) => String.includes(response, '"_tag":"Exit"')

// A client's WebSocket text frame holding `text`, shorter than 126 bytes,
// masked with a key of zeros, as RFC 6455 has a client send one.
const clientFrame = (text: string) => {
  const payload = new TextEncoder().encode(text)
  return new Uint8Array([0x81, 128 + payload.length, 0, 0, 0, 0, ...payload])
}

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
      // A stored HTML or SVG file, opened as a page, runs no script as this host.
      assert.strictEqual(withBearer.headers["content-security-policy"], "sandbox")
      assert.isTrue(Bytes.Equivalence(new Uint8Array(yield* withBearer.arrayBuffer), FakeComfy.imageBytes))

      // The session cookie from POST /session (for browser <img> tags) -> 200 PNG bytes
      const connection = yield* ComfyConnection.ComfyConnection
      const sessionHost = yield* Layer.build(
        hostThrough(Layer.succeed(ComfyConnection.ComfyConnection, connection), { sessionPath: "/session" })
      )
      const sessionOrigin = new URL(
        String.replace(yield* FakeComfy.hostUrl.pipe(Effect.provide(sessionHost)), /^ws/, "http")
      ).origin
      const sessionCookieHeader = yield* sessionCookie(sessionOrigin, FakeComfy.token)
      const withSession = yield* http.execute(
        HttpClientRequest.get(new URL(imageUrl.pathname, sessionOrigin)).pipe(
          HttpClientRequest.setHeader("cookie", `other=1; ${sessionCookieHeader}`)
        )
      )
      assert.strictEqual(withSession.status, 200)
      assert.isTrue(Bytes.Equivalence(new Uint8Array(yield* withSession.arrayBuffer), FakeComfy.imageBytes))

      // A cookie holding the token itself, as 0.0.2 accepted here, still works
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

      // A cookie with any other value -> 401
      const forged = yield* http.execute(
        HttpClientRequest.get(imageUrl).pipe(
          HttpClientRequest.setHeader("cookie", `${ComfyHost.defaultCookieName}=forged`)
        )
      )
      assert.strictEqual(forged.status, 401)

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
    }).pipe(Effect.scoped)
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
          cookieAuth: true,
          sessionPath: "/session",
          allowedOrigins: ["https://studio.example"]
        })
      )
      const wsUrl = yield* FakeComfy.hostUrl.pipe(Effect.provide(hostCtx))
      const httpOrigin = new URL(String.replace(wsUrl, /^ws/, "http")).origin
      const cookie = yield* sessionCookie(httpOrigin, secret)

      // Same-origin browser WebSocket authenticates with the session cookie alone.
      const sameOrigin = yield* Layer.build(
        ComfyClient.layerRemote({
          url: wsUrl,
          headers: { cookie, origin: httpOrigin }
        }).pipe(Layer.provide(NodeSocket.layerWebSocketConstructor))
      )
      const stats = yield* Effect.flatMap(ComfyClient.ComfyClient, (comfy) => comfy("GetSystemStats")).pipe(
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
      const statsAllowed = yield* Effect.flatMap(ComfyClient.ComfyClient, (comfy) => comfy("GetSystemStats")).pipe(
        Effect.provide(allowedOrigin)
      )
      assert.strictEqual(statsAllowed.system.os, "posix")

      // A cookie that holds the token itself opens only /images and /previews, not /rpc.
      const tokenCookie = yield* Layer.build(
        ComfyClient.layerRemote({
          url: wsUrl,
          headers: { cookie: `${ComfyHost.defaultCookieName}=${Redacted.value(secret)}`, origin: httpOrigin }
        }).pipe(Layer.provide(NodeSocket.layerWebSocketConstructor))
      )
      const tokenRefused = yield* Effect.flatMap(ComfyClient.ComfyClient, (comfy) => comfy("GetSystemStats")).pipe(
        Effect.provide(tokenCookie),
        Effect.flip
      )
      assert.instanceOf(tokenRefused, ComfyError.ComfyRequestError)
      assert.strictEqual(tokenRefused.status, 401)

      // Disallowed cross-origin request is rejected with HTTP 403 before WebSocket upgrade.
      const rpcHttpUrl = new URL(String.replace(wsUrl, /^ws/, "http"))
      const evil = yield* http.execute(
        HttpClientRequest.get(rpcHttpUrl).pipe(
          HttpClientRequest.setHeader("origin", "https://evil.example"),
          HttpClientRequest.setHeader("cookie", cookie)
        )
      )
      assert.strictEqual(evil.status, 403)

      // Without cookieAuth (the default), /rpc refuses the session cookie while keeping Bearer working.
      const noCookieCtx = yield* Layer.build(
        hostThrough(Layer.succeed(ComfyConnection.ComfyConnection, connection), { token: secret })
      )
      const noCookieUrl = yield* FakeComfy.hostUrl.pipe(Effect.provide(noCookieCtx))
      const noCookieOrigin = new URL(String.replace(noCookieUrl, /^ws/, "http")).origin
      const cookieClient = yield* Layer.build(
        ComfyClient.layerRemote({
          url: noCookieUrl,
          headers: { cookie, origin: noCookieOrigin }
        }).pipe(Layer.provide(NodeSocket.layerWebSocketConstructor))
      )
      const rejected = yield* Effect.flatMap(ComfyClient.ComfyClient, (comfy) => comfy("GetSystemStats")).pipe(
        Effect.provide(cookieClient),
        Effect.flip
      )
      assert.instanceOf(rejected, ComfyError.ComfyRequestError)
      assert.strictEqual(rejected.status, 401)
      const bearerClient = yield* Layer.build(
        ComfyClient.layerRemote({ url: noCookieUrl, token: secret }).pipe(
          Layer.provide(NodeSocket.layerWebSocketConstructor)
        )
      )
      const bearerStats = yield* Effect.flatMap(ComfyClient.ComfyClient, (comfy) => comfy("GetSystemStats")).pipe(
        Effect.provide(bearerClient)
      )
      assert.strictEqual(bearerStats.system.os, "posix")
    }).pipe(Effect.scoped)
  )

  it.effect("runs a workflow over the /rpc WebSocket for a browser page that sends only its session cookie", () =>
    Effect.gen(function* () {
      const connection = yield* ComfyConnection.ComfyConnection
      const secret = Redacted.make("browser-run-secret")
      const hostCtx = yield* Layer.build(
        hostThrough(Layer.succeed(ComfyConnection.ComfyConnection, connection), {
          token: secret,
          cookieAuth: true,
          sessionPath: "/session",
          allowedOrigins: ["https://studio.example"]
        })
      )
      const url = yield* FakeComfy.hostUrl.pipe(Effect.provide(hostCtx))
      const hostOrigin = yield* httpOriginOf(hostCtx)
      const cookie = yield* sessionCookie(hostOrigin, secret)
      // What a browser sends from a page on `origin`: the cookie it keeps for
      // the host's site, and the page's origin; no token.
      const runFrom = (origin: string) =>
        Effect.gen(function* () {
          const page = yield* Layer.build(
            ComfyClient.layerRemote({ url, headers: { cookie, origin } }).pipe(
              Layer.provide(NodeSocket.layerWebSocketConstructor)
            )
          )
          const comfy = Context.get(page, ComfyClient.ComfyClient)
          return ComfySchema.imagesOf(yield* ComfySchema.outputsOf(comfy("Run", { workflow })))
        })
      assert.deepStrictEqual(yield* runFrom(hostOrigin), [FakeComfy.outputImage])
      assert.deepStrictEqual(yield* runFrom("https://studio.example"), [FakeComfy.outputImage])
      // A page on an origin the host does not list is refused before the
      // upgrade, which the client learns over HTTP.
      const refused = yield* Effect.flip(runFrom("https://evil.example"))
      assert.instanceOf(refused, ComfyError.ComfyRequestError)
      assert.strictEqual(refused.status, 403)
    }).pipe(Effect.scoped)
  )

  it.effect("answers a WebSocket upgrade without the token with 401, and upgrades none it refuses", () =>
    Effect.gen(function* () {
      const connection = yield* ComfyConnection.ComfyConnection
      const secret = Redacted.make("upgrade-secret")
      const bearerHost = yield* Layer.build(
        hostThrough(Layer.succeed(ComfyConnection.ComfyConnection, connection), { token: secret })
      )
      const bearerWs = yield* FakeComfy.hostUrl.pipe(Effect.provide(bearerHost))
      const bearerUrl = new URL(String.replace(bearerWs, /^ws/, "http"))
      assert.strictEqual(yield* upgradeStatus(bearerUrl, []), 401)
      assert.strictEqual(yield* upgradeStatus(bearerUrl, ["Authorization: Bearer wrong"]), 401)
      assert.strictEqual(yield* upgradeStatus(bearerUrl, [`Authorization: Bearer ${Redacted.value(secret)}`]), 101)

      // With cookieAuth, the session cookie opens the WebSocket too; without
      // it, the same cookie opens nothing.
      const cookieHost = yield* Layer.build(
        hostThrough(Layer.succeed(ComfyConnection.ComfyConnection, connection), {
          token: secret,
          cookieAuth: true,
          sessionPath: "/session"
        })
      )
      const cookieUrl = new URL(
        String.replace(yield* FakeComfy.hostUrl.pipe(Effect.provide(cookieHost)), /^ws/, "http")
      )
      const cookie = yield* sessionCookie(cookieUrl.origin, secret)
      assert.strictEqual(yield* upgradeStatus(cookieUrl, [`Cookie: ${cookie}`, `Origin: ${cookieUrl.origin}`]), 101)
      assert.strictEqual(yield* upgradeStatus(cookieUrl, [`Origin: ${cookieUrl.origin}`]), 401)
      assert.strictEqual(yield* upgradeStatus(bearerUrl, [`Cookie: ${cookie}`, `Origin: ${bearerUrl.origin}`]), 401)

      // An RPC call sent right behind the upgrade request is never read when
      // the upgrade is refused: no answer comes, and the server closes the
      // connection. Behind an upgrade the host accepts, it runs.
      const interrupt = clientFrame('{"_tag":"Request","id":"1","tag":"Interrupt","payload":{"any":true},"headers":[]}')
      const refused = yield* rawExchange(bearerUrl, upgradeHead(bearerUrl, []), interrupt, (response) =>
        answered(response)
      )
      assert.strictEqual(statusOf(refused), 401)
      assert.isFalse(answered(refused))
      const upgraded = yield* rawExchange(
        bearerUrl,
        upgradeHead(bearerUrl, [`Authorization: Bearer ${Redacted.value(secret)}`]),
        interrupt,
        (response) => answered(response)
      )
      assert.strictEqual(statusOf(upgraded), 101)
      assert.isTrue(answered(upgraded))
      assert.lengthOf(yield* (yield* FakeComfy.Fake).posted("/interrupt"), 1)
    }).pipe(Effect.scoped)
  )

  it.effect("refuses an older client's Interrupt that does not say what to stop, and stops nothing", () =>
    Effect.gen(function* () {
      const connection = yield* ComfyConnection.ComfyConnection
      const secret = Redacted.make("older-client")
      const host = yield* Layer.build(
        hostThrough(Layer.succeed(ComfyConnection.ComfyConnection, connection), { token: secret })
      )
      const url = new URL(String.replace(yield* FakeComfy.hostUrl.pipe(Effect.provide(host)), /^ws/, "http"))
      const response = yield* rawExchange(
        url,
        upgradeHead(url, [`Authorization: Bearer ${Redacted.value(secret)}`]),
        clientFrame('{"_tag":"Request","id":"1","tag":"Interrupt","payload":{},"headers":[]}'),
        (received) => answered(received)
      )
      assert.include(response, "Give promptId, or any to interrupt whatever runs")
      assert.deepStrictEqual(yield* (yield* FakeComfy.Fake).posted("/interrupt"), [])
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
            cookieAuth: true,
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

        // Valid POST /session (via JSON token) sets an HttpOnly SameSite=Strict cookie
        // that does not hold the token, and is not Secure over plain http.
        const goodLogin = yield* http.execute(
          HttpClientRequest.post(sessionUrl).pipe(
            HttpClientRequest.setHeader("origin", baseOrigin),
            HttpClientRequest.setBody(HttpBody.jsonUnsafe({ token: Redacted.value(secret) }))
          )
        )
        assert.strictEqual(goodLogin.status, 204)
        const setCookie = goodLogin.headers["set-cookie"] ?? ""
        assert.include(setCookie, `${ComfyHost.defaultCookieName}=`)
        assert.notInclude(setCookie, Redacted.value(secret))
        assert.include(setCookie, "HttpOnly")
        assert.include(setCookie, "SameSite=Strict")
        assert.include(setCookie, "Path=/")
        assert.notInclude(setCookie, "Secure")
        const cookie = Cookies.toCookieHeader(goodLogin.cookies)

        // Behind a TLS proxy (x-forwarded-proto: https) the cookie is Secure.
        const proxiedLogin = yield* http.execute(
          HttpClientRequest.post(sessionUrl).pipe(
            HttpClientRequest.setHeader("origin", baseOrigin),
            HttpClientRequest.setHeader("x-forwarded-proto", "https"),
            HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(secret)}`)
          )
        )
        assert.strictEqual(proxiedLogin.status, 204)
        assert.include(proxiedLogin.headers["set-cookie"] ?? "", "Secure")
        assert.strictEqual(Cookies.toCookieHeader(proxiedLogin.cookies), cookie)

        // Unary + streaming RPCs over HTTP using the cookie (and Bearer)
        const httpClient = yield* Layer.build(
          ComfyClient.layerRemoteHttp({
            url: rpcHttpUrl,
            headers: { cookie, origin: baseOrigin }
          })
        )
        const stats = yield* Effect.flatMap(ComfyClient.ComfyClient, (comfy) => comfy("GetSystemStats")).pipe(
          Effect.provide(httpClient)
        )
        assert.strictEqual(stats.system.os, "posix")

        const outputs = yield* Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
          ComfySchema.outputsOf(comfy("Run", { workflow }))
        ).pipe(Effect.provide(httpClient))
        assert.deepStrictEqual(ComfySchema.imagesOf(outputs), [FakeComfy.outputImage])

        // Cross-origin POST /rpc rejected with 403
        const evilRpc = yield* http.execute(
          HttpClientRequest.post(rpcHttpUrl).pipe(
            HttpClientRequest.setHeader("origin", "https://evil.example"),
            HttpClientRequest.setHeader("cookie", cookie)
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

      const job = yield* comfy("GetJob", { promptId: failId })
      assert.strictEqual(job.status, "failed")
      assert.isUndefined(job.executionError?.traceback)
      assert.notInclude(Formatter.formatJson(job), "File ...")

      const failed = yield* comfy("ListJobs", { status: ["failed"] })
      assert.strictEqual(failed.jobs.length, 1)
      assert.notInclude(Formatter.formatJson(failed), "File ...")
    }).pipe(Effect.scoped)
  )

  it.effect("serves ComfyUI's features, node replacements and log, which it stops following with its caller", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const hostUrl = yield* FakeComfy.hostUrl
      const remote = yield* Layer.build(ComfyClient.layerRemote({ url: hostUrl, token: FakeComfy.token }))
      const comfy = Context.get(remote, ComfyClient.ComfyClient)
      assert.deepStrictEqual(yield* comfy("GetFeatures"), FakeComfy.serverFeatures)
      assert.strictEqual(Record.size(yield* comfy("GetNodeReplacements")), 4)
      yield* fake.log("held\n")
      const logs = yield* Stream.runCollect(Stream.take(comfy("SubscribeLogs", { backlog: true }), 1))
      assert.deepStrictEqual(
        Array.map(logs, (entry) => entry.text),
        ["held\n"]
      )
      // The host's connection gives up the subscription once the caller's stream ends.
      yield* Stream.runHead(Stream.filter(fake.logSubscribers, (ids) => ids.length === 0))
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

  it.effect("reports /readyz not ready when ComfyUI hangs past two seconds, while /healthz answers", () =>
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient
      const connection = yield* ComfyConnection.ComfyConnection
      const asked = yield* Latch.make(false)
      // ComfyUI answers everything but the readiness check, which never returns.
      const hung = {
        ...connection,
        http: HttpClient.transform(connection.http, (answer, request) =>
          String.endsWith(request.url, "/api/system_stats") ? Effect.andThen(asked.open, Effect.never) : answer
        )
      }
      const host = yield* Layer.build(
        hostThrough(Layer.succeed(ComfyConnection.ComfyConnection, hung), { healthEndpoints: true })
      )
      const base = yield* httpOriginOf(host)

      const ready = yield* Effect.forkChild(http.get(`${base}/readyz`))
      yield* asked.await
      assert.strictEqual((yield* http.get(`${base}/healthz`)).status, 200)
      yield* TestClock.adjust("2 seconds")
      assert.strictEqual((yield* Fiber.join(ready)).status, 503)
    }).pipe(Effect.scoped)
  )

  it.effect("reports /readyz from whether ComfyUI answers, checking it at most once every five seconds", () =>
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient
      const connection = yield* ComfyConnection.ComfyConnection

      // A ComfyUI nothing listens for: the host is alive, but not ready.
      const unreachable = yield* Layer.build(
        hostThrough(ComfyConnection.layer({ baseUrl: new URL("http://127.0.0.1:1") }), { healthEndpoints: true })
      )
      const unreachableBase = yield* httpOriginOf(unreachable)
      assert.strictEqual((yield* http.get(`${unreachableBase}/healthz`)).status, 200)
      const unready = yield* http.get(`${unreachableBase}/readyz`)
      assert.strictEqual(unready.status, 503)
      assert.strictEqual(unready.headers["content-type"], "application/problem+json")

      // One check stands for five seconds.
      const probes = yield* Ref.make(0)
      const counted = {
        ...connection,
        http: HttpClient.tapRequest(connection.http, () => Ref.update(probes, (n) => n + 1))
      }
      const reachable = yield* Layer.build(
        hostThrough(Layer.succeed(ComfyConnection.ComfyConnection, counted), { healthEndpoints: true })
      )
      const reachableBase = yield* httpOriginOf(reachable)
      // /healthz does not ask ComfyUI.
      assert.strictEqual((yield* http.get(`${reachableBase}/healthz`)).status, 200)
      assert.strictEqual(yield* Ref.get(probes), 0)
      for (let i = 0; i < 3; i++) {
        assert.strictEqual((yield* http.get(`${reachableBase}/readyz`)).status, 200)
      }
      assert.strictEqual((yield* http.get(`${reachableBase}/healthz`)).status, 200)
      assert.strictEqual(yield* Ref.get(probes), 1)
      yield* TestClock.adjust("5 seconds")
      assert.strictEqual((yield* http.get(`${reachableBase}/readyz`)).status, 200)
      assert.strictEqual(yield* Ref.get(probes), 2)
    }).pipe(Effect.scoped)
  )

  it.effect("runs one /readyz check at a time, however many probes arrive together", () =>
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient
      const connection = yield* ComfyConnection.ComfyConnection
      const probes = yield* Ref.make(0)
      const asked = yield* Latch.make(false)
      const answer = yield* Latch.make(false)
      // ComfyUI answers the readiness check only when the test says so.
      const slow = {
        ...connection,
        http: HttpClient.transform(connection.http, (response, request) =>
          String.endsWith(request.url, "/api/system_stats")
            ? Effect.andThen(
                Effect.andThen(
                  Ref.update(probes, (n) => n + 1),
                  asked.open
                ),
                Effect.andThen(answer.await, response)
              )
            : response
        )
      }
      const arrived = yield* Queue.unbounded<string>()
      const host = yield* Layer.build(
        HttpRouter.serve(ComfyHost.layer({ token: FakeComfy.token, healthEndpoints: true }), {
          disableListenLog: true,
          disableLogger: true,
          middleware: (app) =>
            Effect.andThen(
              Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => Queue.offer(arrived, request.url)),
              app
            )
        }).pipe(Layer.provide(Layer.succeed(ComfyConnection.ComfyConnection, slow)), Layer.provideMerge(nodeHttpServer))
      )
      const base = yield* httpOriginOf(host)
      const probing = yield* Effect.forkChild(
        Effect.forEach([1, 2, 3], () => http.get(`${base}/readyz`), { concurrency: 3 })
      )
      // All three reached the host, and one of them is asking ComfyUI.
      yield* Queue.takeN(arrived, 3)
      yield* asked.await
      yield* answer.open
      const answers = yield* Fiber.join(probing)
      assert.deepStrictEqual(
        Array.map(answers, (response) => response.status),
        [200, 200, 200]
      )
      assert.strictEqual(yield* Ref.get(probes), 1)
    }).pipe(Effect.scoped)
  )

  it.effect("opens a WebSocket that gave up again once ComfyUI answers, and is not ready until it connects", () =>
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const webSocket = yield* Socket.WebSocketConstructor
      const sockets = MutableRef.make(false)
      const tries = MutableRef.make(0)
      // ComfyUI's HTTP answers throughout; its WebSocket only once the test lets it.
      const connection = Context.get(
        yield* Layer.build(
          ComfyConnection.layer({
            baseUrl,
            reconnect: Schedule.max([Schedule.spaced("10 seconds"), Schedule.recurs(1)])
          }).pipe(
            Layer.provide(
              Layer.succeed(Socket.WebSocketConstructor, (url, options) => {
                MutableRef.update(tries, (n) => n + 1)
                return MutableRef.get(sockets) ? webSocket(url, options) : refusedSocket
              })
            )
          )
        ),
        ComfyConnection.ComfyConnection
      )
      const { guards } = ComfyConnection.ConnectionState
      const reaches = (guard: (state: ComfyConnection.ConnectionState) => boolean) =>
        Stream.runHead(Stream.filter(connection.state, (state) => guard(state)))
      const host = yield* Layer.build(
        hostThrough(Layer.succeed(ComfyConnection.ComfyConnection, connection), { healthEndpoints: true })
      )
      const base = yield* httpOriginOf(host)
      const readyz = Effect.map(http.get(`${base}/readyz`), (response) => response.status)

      // A host whose socket was never opened is ready.
      assert.strictEqual(yield* readyz, 200)

      // The socket is opened, cannot connect, and gives up.
      const opening = yield* Effect.forkChild(Effect.exit(Effect.scoped(connection.events)))
      yield* reaches((state) => guards.Connecting(state))
      yield* Effect.repeat(Effect.andThen(TestClock.adjust("10 seconds"), Stream.runHead(connection.state)), {
        until: (state) => Option.exists(state, (current) => guards.GaveUp(current)),
        times: 20
      })
      assert.isTrue(Exit.isFailure(yield* Fiber.join(opening)))
      const triesBefore = MutableRef.get(tries)

      // /readyz finds ComfyUI answering and the socket given up: not ready, and
      // the socket is opened again.
      yield* TestClock.adjust("5 seconds")
      assert.strictEqual(yield* readyz, 503)
      yield* reaches((state) => guards.Connecting(state))
      assert.isAbove(MutableRef.get(tries), triesBefore)

      // Trying again, it is still not ready.
      yield* TestClock.adjust("5 seconds")
      assert.strictEqual(yield* readyz, 503)

      // Once the socket connects, it is.
      MutableRef.set(sockets, true)
      yield* TestClock.adjust("5 seconds")
      yield* reaches((state) => guards.Connected(state))
      yield* TestClock.adjust("5 seconds")
      assert.strictEqual(yield* readyz, 200)
    }).pipe(Effect.scoped)
  )

  it.effect("dies at build on an invalid cookieName or maxBodySize", () =>
    Effect.gen(function* () {
      const connection = Layer.succeed(ComfyConnection.ComfyConnection, yield* ComfyConnection.ComfyConnection)
      const cases: ReadonlyArray<readonly [option: string, options: Partial<ComfyHost.Options>]> = [
        ["cookieName", { cookieName: "has space" }],
        ["cookieName", { cookieName: "semi;colon" }],
        ["cookieName", { cookieName: "" }],
        ["maxBodySize", { maxBodySize: 0 }],
        ["maxBodySize", { maxBodySize: -1 }]
      ]
      for (const [option, options] of cases) {
        const exit = yield* Effect.exit(Layer.build(hostThrough(connection, options)))
        assert.isTrue(Exit.isFailure(exit) && Cause.hasDies(exit.cause), option)
        if (Exit.isFailure(exit)) {
          const error = Cause.squash(exit.cause)
          assert.instanceOf(error, ComfyConnection.InvalidOption)
          assert.strictEqual(error.option, option)
        }
      }
      // `__Host-` names are valid cookie names.
      yield* Layer.build(hostThrough(connection, { cookieName: "__Host-comfy" }))
      expectTypeOf<typeof ComfyHost.defaultCookieName>().toEqualTypeOf<"comfy_host_token">()
    }).pipe(Effect.scoped)
  )

  it.effect("checks the bearer token before reading an HTTP RPC or session body, and caps the body", () =>
    Effect.gen(function* () {
      const connection = yield* ComfyConnection.ComfyConnection
      const secret = Redacted.make("upload-secret")
      const hostCtx = yield* Layer.build(
        hostThrough(Layer.succeed(ComfyConnection.ComfyConnection, connection), {
          token: secret,
          protocol: "http",
          sessionPath: "/session",
          maxBodySize: "16 KiB"
        })
      )
      const rpcUrl = new URL(String.replace(yield* FakeComfy.hostUrl.pipe(Effect.provide(hostCtx)), /^ws/, "http"))

      // A caller without the token is refused once it sends more than a small
      // call needs, while most of its upload is still to come, whatever
      // maxBodySize allows a caller with it.
      const defaultCapCtx = yield* Layer.build(
        hostThrough(Layer.succeed(ComfyConnection.ComfyConnection, connection), { token: secret, protocol: "http" })
      )
      const defaultCapUrl = new URL(
        String.replace(yield* FakeComfy.hostUrl.pipe(Effect.provide(defaultCapCtx)), /^ws/, "http")
      )
      assert.strictEqual(yield* statusBeforeUploadEnds(defaultCapUrl, "/rpc", [], kib(80)), 401)
      assert.strictEqual(yield* statusBeforeUploadEnds(rpcUrl, "/rpc", [], kib(80)), 401)
      assert.strictEqual(yield* statusBeforeUploadEnds(rpcUrl, "/rpc", [], kib(80), { chunked: true }), 401)
      // ...and never more than one with the token may send.
      assert.strictEqual(yield* statusBeforeUploadEnds(rpcUrl, "/rpc", [], kib(20)), 401)
      assert.strictEqual(yield* statusBeforeUploadEnds(rpcUrl, "/rpc", ["Authorization: Bearer wrong"], kib(80)), 401)
      assert.strictEqual(yield* statusBeforeUploadEnds(rpcUrl, "/session", [], kib(80)), 401)

      // A caller with the token may send up to maxBodySize.
      const bearer = `Authorization: Bearer ${Redacted.value(secret)}`
      assert.strictEqual(yield* statusBeforeUploadEnds(rpcUrl, "/rpc", [bearer], kib(20)), 413)
      assert.strictEqual(yield* statusBeforeUploadEnds(rpcUrl, "/rpc", [bearer], kib(20), { chunked: true }), 413)

      // Small calls still get their typed answers.
      const unauthorized = yield* Layer.build(
        ComfyClient.layerRemoteHttp({ url: rpcUrl.href, token: Redacted.make("wrong") })
      )
      const refused = yield* Effect.flatMap(ComfyClient.ComfyClient, (comfy) => comfy("GetSystemStats")).pipe(
        Effect.provide(unauthorized),
        Effect.flip
      )
      assert.instanceOf(refused, ComfyError.ComfyRequestError)
      assert.strictEqual(refused.status, 401)
      const authorized = yield* Layer.build(ComfyClient.layerRemoteHttp({ url: rpcUrl.href, token: secret }))
      const stats = yield* Effect.flatMap(ComfyClient.ComfyClient, (comfy) => comfy("GetSystemStats")).pipe(
        Effect.provide(authorized)
      )
      assert.strictEqual(stats.system.os, "posix")

      // A call the host refuses with a bare status, before reading its body,
      // fails with that status rather than a decoding defect.
      const tooBig = yield* uploadTooBig(authorized)
      assert.instanceOf(tooBig, ComfyError.ComfyRequestError)
      assert.strictEqual(tooBig.status, 413)
      const refusedBig = yield* uploadTooBig(unauthorized)
      assert.instanceOf(refusedBig, ComfyError.ComfyRequestError)
      assert.strictEqual(refusedBig.status, 401)
    }).pipe(Effect.scoped)
  )

  it.effect("reads ComfyUI answers larger than maxBodySize through Node's HTTP client", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      // Node's client reads a response's body under the same `MaxBodySize` the
      // host caps a request's with, so the cap must not reach the handlers.
      const host = yield* Layer.build(
        hostThrough(ComfyConnection.layer({ baseUrl }).pipe(Layer.provide(NodeHttpClient.layerNodeHttp)), {
          protocol: "http",
          maxBodySize: "1 KiB"
        })
      )
      const url = String.replace(yield* FakeComfy.hostUrl.pipe(Effect.provide(host)), /^ws/, "http")
      const client = yield* Layer.build(ComfyClient.layerRemoteHttp({ url, token: FakeComfy.token }))
      const info = yield* Effect.flatMap(ComfyClient.ComfyClient, (comfy) => comfy("GetObjectInfo", {})).pipe(
        Effect.provide(client)
      )
      assert.isAbove(Formatter.formatJson(info).length, 1024)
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

      const first = yield* comfy("GetSystemStats")
      assert.strictEqual(first.system.os, "posix")

      const limited = yield* Effect.flip(comfy("GetSystemStats"))
      assert.instanceOf(limited, ComfyError.ComfyRequestError)
      assert.strictEqual(limited.status, 429)
      assert.isTrue(ComfyError.isTransient(limited))

      // Unlisted procedure is not throttled.
      const folders = yield* comfy("ListModelFolders")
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
