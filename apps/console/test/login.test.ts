import { assert, layer } from "@effect/vitest"
import { Array, Effect, Redacted } from "effect"
import { Cookies, HttpClientRequest } from "effect/http"
import { ComfyHost } from "effect-comfy"
import { FakeComfy } from "effect-comfy/testing"
import { Browser } from "happy-dom"
import { loginDocument } from "../src/index.ts"
import { FakeBackend, serveConsole } from "./consoleServer.ts"

const token = Redacted.value(FakeComfy.token)

layer(FakeBackend, { buildPerTest: true })("the console's login", (it) => {
  it.effect("is all that someone who isn't logged in gets, on every page", () =>
    Effect.gen(function* () {
      const { asked, http } = yield* serveConsole
      const requests = Array.cartesian(
        ["/", "/system", "/system/", "/system?unknown=1", "/does-not-exist", "/client.js"],
        [
          {},
          { authorization: "Bearer wrong" },
          { cookie: `${ComfyHost.defaultCookieName}=wrong` },
          { cookie: `another=${token}` }
        ]
      )
      for (const [page, headers] of requests) {
        const answer = yield* http.execute(HttpClientRequest.get(page, { headers }))
        assert.strictEqual(answer.status, 401, page)
        assert.strictEqual(yield* answer.text, loginDocument, page)
        assert.strictEqual(answer.headers["cache-control"], "no-store")

        const head = yield* http.execute(HttpClientRequest.head(page, { headers }))
        assert.strictEqual(head.status, 401, page)
      }
      assert.strictEqual(yield* asked, 0, "ComfyUI is not asked for someone who gets nothing of it")
    })
  )

  it.effect("opens the pages, until the session ends", () =>
    Effect.gen(function* () {
      const { http, origin } = yield* serveConsole
      const login = yield* http.execute(
        HttpClientRequest.post("/session", { headers: { origin, authorization: `Bearer ${token}` } })
      )
      const get = (page: string, headers: Record<string, string>) =>
        http.execute(HttpClientRequest.get(page, { headers }))
      for (const headers of [{ cookie: Cookies.toCookieHeader(login.cookies) }, { authorization: `Bearer ${token}` }]) {
        const system = yield* get("/system", headers)
        assert.strictEqual(system.status, 200)
        assert.include(yield* system.text, "OS: posix")
        // Or a proxy could keep the page, and give it to someone who isn't logged in.
        assert.strictEqual(system.headers["cache-control"], "no-store")
      }

      const logout = yield* http.execute(HttpClientRequest.delete("/session", { headers: { origin } }))
      const after = yield* get("/system", { cookie: Cookies.toCookieHeader(logout.cookies) })
      assert.strictEqual(after.status, 401)
    })
  )

  it.effect("works from its page in a browser, which then shows the page asked for", () =>
    Effect.gen(function* () {
      const { origin } = yield* serveConsole
      const browser = yield* Effect.acquireRelease(
        Effect.sync(
          () =>
            new Browser({
              settings: {
                enableJavaScriptEvaluation: true,
                suppressInsecureJavaScriptEnvironmentWarning: true,
                // The console's own script, which nothing bundles yet.
                disableJavaScriptFileLoading: true,
                handleDisabledFileLoadingAsSuccess: true
              }
            })
        ),
        (opened) => Effect.promise(() => opened.close())
      )
      const page = browser.newPage()
      const text = () => page.mainFrame.document.body.textContent
      const logIn = (typed: string) => {
        const { document } = page.mainFrame
        document.querySelector("input")?.setAttribute("value", typed)
        document.querySelector("button")?.click()
      }

      yield* Effect.promise(() => page.goto(`${origin}/system`))
      assert.notInclude(text(), "posix")
      logIn("wrong")
      yield* Effect.promise(() => page.waitUntilComplete())
      assert.include(text(), "Wrong token")
      logIn(` ${token}\n`)
      yield* Effect.promise(() => page.waitForNavigation())
      assert.include(text(), "OS: posix")
      assert.strictEqual(page.url, `${origin}/system`)
    })
  )
})
