import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Bytes, Context, Effect, Layer, Redacted } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { RpcSerialization } from "effect/rpc"
import { ComfyClient, ComfyConnection, ComfyHost, ComfySchema } from "../src/index.ts"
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
})
