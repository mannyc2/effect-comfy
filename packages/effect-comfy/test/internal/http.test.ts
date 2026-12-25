import { assert, describe, it } from "@effect/vitest"
import { Array, Context, Effect, Layer, MutableRef, Schema, String } from "effect"
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http"
import { Socket } from "effect/socket"
import { ComfyConnection, ComfyError } from "../../src/index.ts"
import * as ComfyHttp from "../../src/internal/http.ts"

// One answer for each way a request can end: read, refused with a status,
// unreadable, of another shape, or never answered.
const server = HttpClient.make((request) => {
  const path = new URL(request.url).pathname
  if (path === "/down") {
    return Effect.fail(
      new HttpClientError.HttpClientError({
        reason: new HttpClientError.TransportError({ request, description: "connect ECONNREFUSED comfy.test" })
      })
    )
  }
  const answers: Readonly<Record<string, Response>> = {
    "/good": Response.json({ count: 1 }),
    "/busy": Response.json({ error: "busy" }, { status: 503 }),
    "/garbled": new Response("<html>not json", { headers: { "content-type": "application/json" } }),
    "/shape": Response.json({ count: "one" }),
    "/long": new Response(String.repeat("x", ComfyHttp.maxErrorBody + 10), { status: 500 }),
    // An emoji is two UTF-16 units; the cut falls between them.
    "/split": new Response(`${String.repeat("x", ComfyHttp.maxErrorBody - 1)}\u{1F600}`, { status: 500 })
  }
  return Effect.succeed(HttpClientResponse.fromWeb(request, answers[path] ?? new Response(null, { status: 404 })))
})

const httpOn = (answering: HttpClient.HttpClient) =>
  Effect.map(
    Layer.build(
      ComfyHttp.layer.pipe(
        Layer.provide(ComfyConnection.layer({ baseUrl: new URL("http://comfy.test") })),
        Layer.provide(Layer.succeed(HttpClient.HttpClient, answering)),
        Layer.provide(Socket.layerWebSocketConstructorGlobal)
      )
    ),
    (context) => Context.get(context, ComfyHttp.ComfyHttp)
  )

const http = httpOn(server)

const Count = Schema.Struct({ count: Schema.Int })

describe("pathPart", () => {
  it("never leads to another path", () => {
    for (const name of ["", ".", ".."]) {
      const { pathname } = new URL(`/api/object_info/${ComfyHttp.pathPart(name)}`, "http://comfy.test")
      assert.strictEqual(pathname, "/api/object_info/%EF%BF%BD", name)
    }
    for (const name of ["...", "%2e%2e", "../..", "..\\..", "a?b#c"]) {
      const { hash, pathname, search } = new URL(`/api/object_info/${ComfyHttp.pathPart(name)}`, "http://comfy.test")
      assert.strictEqual(decodeURIComponent(String.slice(pathname, "/api/object_info/".length)), name)
      assert.strictEqual(`${search}${hash}`, "")
    }
  })
})

describe("ComfyHttp", () => {
  it.effect("tells a server that is down, one that refused, and one whose answer changed apart", () =>
    Effect.gen(function* () {
      const { getJson } = yield* http
      assert.deepStrictEqual(yield* getJson("/good", Count), { count: 1 })
      const failed = (path: string) => Effect.flip(getJson(path, Count))

      const down = yield* failed("/down")
      assert.instanceOf(down.reason, ComfyError.ComfyUnreachable)
      const busy = yield* failed("/busy")
      assert.deepStrictEqual(
        busy.reason,
        new ComfyError.ErrorStatus({
          status: 503,
          message: "ComfyUI answered with status 503",
          body: `{"error":"busy"}`
        })
      )
      assert.strictEqual(busy.body, `{"error":"busy"}`)
      // An empty answer is no body.
      const missing = yield* failed("/missing")
      assert.deepStrictEqual(
        missing.reason,
        new ComfyError.ErrorStatus({ status: 404, message: "ComfyUI answered with status 404" })
      )
      const garbled = yield* failed("/garbled")
      assert.instanceOf(garbled.reason, ComfyError.InvalidAnswer)
      const shape = yield* failed("/shape")
      assert.instanceOf(shape.reason, ComfyError.InvalidAnswer)
      assert.strictEqual(shape.status, 200)

      // A long answer is cut, and a host keeps none.
      const long = yield* failed("/long")
      assert.strictEqual(long.body, String.repeat("x", ComfyHttp.maxErrorBody))
      // A cut through a surrogate pair leaves U+FFFD, not half of the pair.
      const split = yield* failed("/split")
      assert.strictEqual(split.body, `${String.repeat("x", ComfyHttp.maxErrorBody - 1)}\uFFFD`)
      const hosted = yield* Effect.provideService(failed("/busy"), ComfyHttp.KeepErrorBodies, false)
      assert.deepStrictEqual(
        hosted.reason,
        new ComfyError.ErrorStatus({ status: 503, message: "ComfyUI answered with status 503" })
      )

      // No message names the server, so a host can pass them on.
      for (const error of [down, busy, garbled, shape]) {
        assert.isFalse(String.includes(error.message, "comfy.test"), error.message)
      }
    }).pipe(Effect.scoped)
  )

  it.effect("drains the body stream of an answer the call needs only the status of", () =>
    Effect.gen(function* () {
      // ComfyUI answers these with no body, but a proxy in front of it may
      // send one, which would hold the connection until it is read.
      const answers = MutableRef.make<ReadonlyArray<Response>>([])
      const drained = MutableRef.make(0)
      const { postJson, send } = yield* httpOn(
        HttpClient.make((request) => {
          const path = new URL(request.url).pathname
          if (path === "/empty") {
            return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 200 })))
          }
          const chunks = [new Uint8Array([1, 2]), new Uint8Array([3, 4])]
          let index = 0
          const body = new ReadableStream<Uint8Array>({
            pull(controller) {
              const chunk = chunks[index++]
              if (chunk !== undefined) {
                controller.enqueue(chunk)
              } else {
                MutableRef.update(drained, (count) => count + 1)
                controller.close()
              }
            }
          })
          const answer = new Response(body)
          MutableRef.update(answers, (earlier) => [...earlier, answer])
          return Effect.succeed(HttpClientResponse.fromWeb(request, answer))
        })
      )
      yield* postJson("/api/interrupt", {})
      yield* send(HttpClientRequest.delete("/api/userdata/workflows%2Fold.json"))
      yield* send(HttpClientRequest.post("/empty"))
      assert.deepStrictEqual(
        Array.map(MutableRef.get(answers), (answer) => answer.bodyUsed),
        [true, true]
      )
      assert.strictEqual(MutableRef.get(drained), 2)
    }).pipe(Effect.scoped)
  )
})
