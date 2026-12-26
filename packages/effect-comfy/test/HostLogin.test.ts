/**
 * Whom a host lets in, and how far: the ways to say who one is, and the doors
 * each of them opens.
 */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Formatter, Layer, Record, Redacted, Ref, Stream, String } from "effect"
import { Cookies, HttpRouter, HttpServerResponse } from "effect/http"
import { ComfyError, ComfyHost } from "../src/index.ts"
import { FakeComfy } from "../src/testing/index.ts"
import { FakeComfyNode } from "./FakeComfyNode.ts"
import { adminToken, bearer, openHost } from "./hosts.ts"

const { token } = FakeComfy
const cookieName = "studio"

type Host = Effect.Success<ReturnType<typeof openHost>>
type Sent = Readonly<Record<string, string>>

// Logs in at the host's `/session`, and gives the cookie header a browser sends from then on.
const logIn = Effect.fnUntraced(function* (host: Host, sent: Sent) {
  const login = yield* host.send("POST", "/session", sent)
  assert.strictEqual(login.status, 204)
  return { cookie: `other=1; ${Cookies.toCookieHeader(login.cookies)}` }
})

// Each way in, by what a request then carries.
const keys = {
  "the token": () => Effect.succeed(bearer(token)),
  "the admin token": () => Effect.succeed(bearer(adminToken)),
  "the cookie of a login": (host: Host) => logIn(host, bearer(token)),
  "the cookie of the admin's login": (host: Host) => logIn(host, bearer(adminToken)),
  "the token as a cookie, as in 0.0.2": () => Effect.succeed({ cookie: `${cookieName}=${Redacted.value(token)}` }),
  nothing: () => Effect.succeed({}),
  "another token": () => Effect.succeed({ authorization: "Bearer wrong" }),
  "another cookie": () => Effect.succeed({ cookie: `${cookieName}=forged` }),
  "a cookie of another name": () =>
    Effect.succeed({ cookie: `${ComfyHost.defaultCookieName}=${Redacted.value(token)}` })
} satisfies Record<string, (host: Host) => Effect.Effect<Sent, unknown>>

const statusOf = <A, R>(call: Effect.Effect<A, ComfyError.ComfyRequestError, R>) =>
  Effect.match(call, { onSuccess: () => 200, onFailure: (error) => error.status })

// Each door, by what someone who tries it gets: 401 when it stays shut. (There is no preview to see behind the second.)
const doors = {
  image: (host: Host, sent: Sent) =>
    Effect.map(host.send("GET", `/images/${FakeComfy.outputImage.filename}`, sent), ({ status }) => status),
  preview: (host: Host, sent: Sent) =>
    Effect.map(host.send("GET", "/previews/none", sent), ({ status }) => (status === 404 ? 200 : status)),
  page: (host: Host, sent: Sent) => Effect.map(host.send("GET", "/page", sent), ({ status }) => status),
  call: (host: Host, sent: Sent) =>
    Effect.flatMap(host.client({ headers: sent }), (comfy) => statusOf(comfy("GetSystemStats"))),
  log: (host: Host, sent: Sent) =>
    Effect.flatMap(host.client({ headers: sent }), (comfy) =>
      statusOf(Stream.runHead(comfy("SubscribeLogs", { backlog: true })))
    )
}

type Door = keyof typeof doors
const media: Array<Door> = ["image", "preview", "page"]

// What each key opens, on a host built with `options`.
const opened = Effect.fnUntraced(function* (options: Partial<ComfyHost.Options>) {
  yield* (yield* FakeComfy.Fake).log("started\n")
  const all = { token, cookieName, sessionPath: "/session", ...options } as const
  const host = yield* openHost(all, {
    pages: HttpRouter.add("GET", "/page", HttpServerResponse.text("the page")).pipe(
      Layer.provide(ComfyHost.layerRequireLogin(all))
    )
  })
  return yield* Effect.all(
    Record.map(keys, (key) =>
      Effect.gen(function* () {
        const sent = yield* key(host)
        const statuses = yield* Effect.all(Record.map(doors, (knock) => knock(host, sent)))
        assert.includeMembers([200, 401], Record.values(statuses))
        return Record.keys(Record.filter(statuses, (status) => status === 200))
      })
    )
  )
}, Effect.scoped)

const nobody = {
  nothing: [],
  "another token": [],
  "another cookie": [],
  "a cookie of another name": []
}

layer(FakeComfyNode, { buildPerTest: true })("What opens a host", (test) => {
  test.effect.each(["websocket", "http"] as const)(
    "that has an admin and takes cookies for calls, over %s",
    (protocol) =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* opened({ protocol, adminToken, cookieAuth: true }), {
          "the token": [...media, "call"],
          "the admin token": [...media, "call", "log"],
          "the cookie of a login": [...media, "call"],
          "the cookie of the admin's login": [...media, "call", "log"],
          "the token as a cookie, as in 0.0.2": media,
          ...nobody
        })
      })
  )

  test.effect("that takes cookies for its pictures and pages alone, as by default", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* opened({ adminToken }), {
        "the token": [...media, "call"],
        "the admin token": [...media, "call", "log"],
        "the cookie of a login": media,
        "the cookie of the admin's login": media,
        "the token as a cookie, as in 0.0.2": media,
        ...nobody
      })
    })
  )

  test.effect("that has no admin: its token opens the log too", () =>
    Effect.gen(function* () {
      const host = yield* openHost()
      yield* (yield* FakeComfy.Fake).log("started\n")
      for (const [door, knock] of Record.toEntries(doors)) {
        if (door !== "page") {
          assert.strictEqual(yield* knock(host, bearer(token)), 200, door)
          assert.strictEqual(yield* knock(host, bearer(adminToken)), 401, door)
        }
      }
    }).pipe(Effect.scoped)
  )
})

// The body of a login that a person types.
const typed = (text: string) => Formatter.formatJson({ token: text })

layer(FakeComfyNode, { buildPerTest: true })("A login at the host's session path", (test) => {
  const withSession = openHost({ sessionPath: "/session", allowedOrigins: ["https://studio.example"] })

  test.effect("takes the token in a header or as JSON, and sets a cookie that does not hold it", () =>
    Effect.gen(function* () {
      const { send } = yield* withSession
      const logins = [
        yield* send("POST", "/session", bearer(token)),
        yield* send("POST", "/session", {}, typed(Redacted.value(token))),
        // Behind a proxy that takes https.
        yield* send("POST", "/session", { ...bearer(token), "x-forwarded-proto": "https" })
      ]
      const cookies = Array.map(logins, ({ headers }) => String.split(headers["set-cookie"] ?? "", "; "))
      const [plain, json, https] = Array.map(cookies, ([value, ...attributes]) => ({ value, attributes }))
      assert.deepStrictEqual(
        Array.map(logins, ({ status }) => status),
        [204, 204, 204]
      )
      assert.match(plain?.value ?? "", /^comfy_host_token=[\w-]{43}$/)
      assert.sameMembers(plain?.attributes ?? [], ["HttpOnly", "SameSite=Strict", "Path=/"])
      assert.deepStrictEqual(json, plain)
      assert.strictEqual(https?.value, plain?.value)
      assert.include(https?.attributes ?? [], "Secure")
    }).pipe(Effect.scoped)
  )

  test.effect("refuses another token, and sets no cookie", () =>
    Effect.gen(function* () {
      const { send } = yield* withSession
      for (const refused of [
        yield* send("POST", "/session"),
        yield* send("POST", "/session", { authorization: "Bearer wrong" }),
        yield* send("POST", "/session", {}, typed("wrong")),
        yield* send("POST", "/session", {}, "no JSON")
      ]) {
        assert.strictEqual(refused.status, 401)
        assert.isUndefined(refused.headers["set-cookie"])
      }
    }).pipe(Effect.scoped)
  )

  test.effect("ends when the page says so", () =>
    Effect.gen(function* () {
      const { send } = yield* withSession
      const logout = yield* send("DELETE", "/session")
      assert.strictEqual(logout.status, 204)
      assert.include(logout.headers["set-cookie"], "Max-Age=0")
    }).pipe(Effect.scoped)
  )
})

layer(FakeComfyNode, { buildPerTest: true })("A page on another origin", (test) => {
  test.effect.each(["websocket", "http"] as const)("reaches a host over %s only when it is listed", (protocol) =>
    Effect.gen(function* () {
      const host = yield* openHost({
        protocol,
        cookieAuth: true,
        sessionPath: "/session",
        allowedOrigins: ["https://studio.example"]
      })
      const sent = yield* logIn(host, bearer(token))
      const from = (origin: string) =>
        Effect.gen(function* () {
          const comfy = yield* host.client({ headers: { ...sent, origin } })
          return [
            yield* statusOf(comfy("GetSystemStats")),
            (yield* host.send("POST", "/session", { ...bearer(token), origin })).status
          ]
        })
      assert.deepStrictEqual(yield* from(host.rpc.origin), [200, 204])
      assert.deepStrictEqual(yield* from("https://studio.example"), [200, 204])
      assert.deepStrictEqual(yield* from("https://evil.example"), [403, 403])
      assert.deepStrictEqual(yield* from("null"), [403, 403])
    }).pipe(Effect.scoped)
  )
})

layer(FakeComfyNode, { buildPerTest: true })("An app's page behind the host's login", (test) => {
  const servePages = Effect.fnUntraced(function* (refused?: HttpServerResponse.HttpServerResponse) {
    const runs = yield* Ref.make(0)
    const page = Effect.as(
      Ref.update(runs, (n) => n + 1),
      HttpServerResponse.text("the page")
    )
    const cached = HttpServerResponse.text("cached", { headers: { "cache-control": "private" } })
    const { send } = yield* openHost(
      {},
      {
        pages: Layer.merge(
          Layer.merge(HttpRouter.add("GET", "/page", page), HttpRouter.add("GET", "/cached", cached)).pipe(
            Layer.provide(ComfyHost.layerRequireLogin({ token }, refused))
          ),
          HttpRouter.add("GET", "/open", HttpServerResponse.text("open"))
        )
      }
    )
    return { runs: Ref.get(runs), get: (path: string, sent?: Sent) => send("GET", path, sent) }
  })

  test.effect("does not run for anyone else, and leaves the app's other pages open", () =>
    Effect.gen(function* () {
      const { get, runs } = yield* servePages()
      assert.strictEqual((yield* get("/page")).status, 401)
      assert.strictEqual(yield* runs, 0)
      assert.strictEqual(yield* (yield* get("/page", bearer(token))).text, "the page")
      assert.strictEqual(yield* runs, 1)
      assert.strictEqual((yield* get("/open")).status, 200)
    }).pipe(Effect.scoped)
  )

  test.effect("can be a page to log in on, and is kept by no cache unless it says so", () =>
    Effect.gen(function* () {
      const { get } = yield* servePages(HttpServerResponse.text("log in here", { status: 401 }))
      const refused = yield* get("/page")
      assert.strictEqual(yield* refused.text, "log in here")
      assert.strictEqual(refused.headers["cache-control"], "no-store")
      assert.strictEqual((yield* get("/page", bearer(token))).headers["cache-control"], "no-store")
      assert.strictEqual((yield* get("/cached", bearer(token))).headers["cache-control"], "private")
    }).pipe(Effect.scoped)
  )
})

layer(FakeComfyNode, { buildPerTest: true })("A host that refuses a call", (test) => {
  test.effect("says when the call wants the admin token, and where comfy reads it", () =>
    Effect.gen(function* () {
      const comfy = yield* (yield* openHost({ adminToken })).client()
      const refused = yield* Effect.flip(Stream.runHead(comfy("SubscribeLogs", {})))
      assert.instanceOf(refused, ComfyError.ComfyRequestError)
      assert.strictEqual(refused.status, 401)
      assert.include(refused.message, "COMFY_HOST_ADMIN_TOKEN")
      const wrong = yield* (yield* openHost({ adminToken })).client({ token: Redacted.make("wrong") })
      assert.include((yield* Effect.flip(wrong("GetSystemStats"))).message, "The ComfyUI host refused the token")
    }).pipe(Effect.scoped)
  )
})
