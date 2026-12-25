import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Redacted } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { ComfyHost } from "../src/index.ts"

const token = Redacted.make("a-long-secret")
const bearer = { authorization: `Bearer ${Redacted.value(token)}` }

// Asks for `GET /page`, a route behind the login of a host built with `cookieName`, and one that is not.
const servePages = (options: {
  readonly cookieName?: string
  readonly refused?: HttpServerResponse.HttpServerResponse
}) =>
  Effect.gen(function* () {
    let ran = 0
    const page = Effect.sync(() => {
      ran += 1
      return HttpServerResponse.text("the page")
    })
    const behindLogin = Layer.mergeAll(
      HttpRouter.add("GET", "/page", page),
      HttpRouter.add("GET", "/cached", HttpServerResponse.text("cached", { headers: { "cache-control": "private" } }))
    ).pipe(Layer.provide(ComfyHost.layerRequireLogin({ token, cookieName: options.cookieName }, options.refused)))
    const open = HttpRouter.add("GET", "/open", HttpServerResponse.text("open"))
    const { handler } = yield* Effect.acquireRelease(
      Effect.sync(() => HttpRouter.toWebHandler(Layer.merge(behindLogin, open), { disableLogger: true })),
      ({ dispose }) => Effect.promise(() => dispose())
    )
    return {
      get: (path: string, headers: Record<string, string> = {}) =>
        Effect.promise(() => handler(new Request(`http://localhost${path}`, { headers }))),
      ran: () => ran
    }
  })

describe("ComfyHost.layerRequireLogin", () => {
  it.effect("runs a route only for a caller with the token or the session cookie", () =>
    Effect.gen(function* () {
      const { get, ran } = yield* servePages({ cookieName: "my_session" })
      for (const headers of [
        {},
        { authorization: "Bearer wrong" },
        { cookie: "my_session=wrong" },
        { cookie: `${ComfyHost.defaultCookieName}=${Redacted.value(token)}` }
      ]) {
        const refused = yield* get("/page", headers)
        assert.strictEqual(refused.status, 401)
        assert.strictEqual(yield* Effect.promise(() => refused.text()), "Unauthorized")
      }
      assert.strictEqual(ran(), 0)

      for (const headers of [bearer, { cookie: `my_session=${Redacted.value(token)}` }]) {
        const answer = yield* get("/page", headers)
        assert.strictEqual(answer.status, 200)
        assert.strictEqual(yield* Effect.promise(() => answer.text()), "the page")
      }
      assert.strictEqual(ran(), 2)
      assert.strictEqual((yield* get("/open")).status, 200)
    })
  )

  it.effect("answers anyone else with the page given, and lets no cache keep an answer by default", () =>
    Effect.gen(function* () {
      const refused = HttpServerResponse.text("log in here", { status: 401 })
      const { get } = yield* servePages({ refused })
      const answer = yield* get("/page")
      assert.strictEqual(yield* Effect.promise(() => answer.text()), "log in here")
      assert.strictEqual(answer.headers.get("cache-control"), "no-store")
      assert.strictEqual((yield* get("/page", bearer)).headers.get("cache-control"), "no-store")
      assert.strictEqual((yield* get("/cached", bearer)).headers.get("cache-control"), "private")
    })
  )
})
