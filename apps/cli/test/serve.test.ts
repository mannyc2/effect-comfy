/** `comfy serve` in front of one ComfyUI. */
import { assert, layer } from "@effect/vitest"
import { Array, Config, Context, Effect, Fiber, Latch, Layer, Predicate, Redacted, Runtime, Stream } from "effect"
import { CliError } from "effect/cli"
import { Cookies, HttpClient, HttpClientRequest } from "effect/http"
import { ComfyClient, ComfyError, ComfySchema } from "effect-comfy"
import { FakeComfy } from "effect-comfy/testing"
import { exposed, MissingToken, missingToken } from "../src/commands/serve.ts"
import { layerWith, refused, serve } from "./comfy.ts"

// A client of the host, with these headers or the host's token.
const clientOf = Effect.fnUntraced(function* (url: string, headers?: Readonly<Record<string, string>>) {
  const built = yield* Layer.build(
    ComfyClient.layerRemote(headers === undefined ? { url, token: Redacted.make("chosen") } : { url, headers })
  )
  return Context.get(built, ComfyClient.ComfyClient)
})

// Logs a browser in, and gives the cookie that it would send from then on.
const logIn = Effect.fnUntraced(function* (origin: string) {
  const http = yield* HttpClient.HttpClient
  const { cookies, status } = yield* http.execute(
    HttpClientRequest.post(`${origin}/session`).pipe(
      HttpClientRequest.setHeaders({ origin, authorization: "Bearer chosen" })
    )
  )
  assert.strictEqual(status, 204)
  return Cookies.toCookieHeader(cookies)
})

const notAnOrigin =
  "Schema validation failed: must be an http:// or https:// origin with no path, query or fragment, such as https://app.example.com"
const notAPath = "Schema validation failed: must be a path such as /session"

layer(layerWith({}), { buildPerTest: true })("comfy serve", (it) => {
  it.effect("serves the procedures to a caller with the token, which it never prints, until it stops", () =>
    Effect.gen(function* () {
      const host = yield* serve([])
      // Listening on loopback, it has nothing to warn of.
      assert.deepStrictEqual(yield* host.said, [`comfy serve: RPC at ${host.url}`])
      const stats = yield* (yield* clientOf(host.url))("GetSystemStats")
      assert.strictEqual(stats.system.comfyui_version, FakeComfy.systemStats.system.comfyui_version)
      // Any answer means that the port is open.
      const http = yield* HttpClient.HttpClient
      const listens = http.get(host.origin).pipe(
        Effect.as(true),
        Effect.catchTag("HttpClientError", () => Effect.succeed(false))
      )
      assert.isTrue(yield* listens)
      yield* host.stop
      assert.isFalse(yield* listens)
    })
  )

  it.effect("does not read COMFY_HOST_URL, which only a caller needs", () =>
    Effect.gen(function* () {
      const host = yield* serve([], { COMFY_HOST_URL: "not a url" })
      yield* (yield* clientOf(host.url))("GetSystemStats")
    })
  )

  it.effect.each([undefined, ""])("does not start with %j for a token, and says how to set one", (token) =>
    Effect.gen(function* () {
      const { err, error } = yield* refused(["serve"], token === undefined ? {} : { COMFY_HOST_TOKEN: token })
      assert.instanceOf(error, MissingToken)
      assert.strictEqual(error[Runtime.errorReported], false)
      assert.include(Array.join(err, "\n"), missingToken)
    })
  )

  it.effect("refuses a token with a space at its end, which no caller could send", () =>
    Effect.gen(function* () {
      const { error } = yield* refused(["serve"], { COMFY_HOST_TOKEN: "chosen " })
      assert.instanceOf(error, Config.ConfigError)
      assert.include(error.message, "COMFY_HOST_TOKEN")
      assert.notInclude(error.message, "chosen")
    })
  )

  it.effect.each<readonly [flag: string, value: string, expected?: string]>([
    ["port", "0"],
    ["port", "65536"],
    ["port", "-1"],
    ["max-payload", "0"],
    ["max-payload", "-1"],
    ["allowed-origin", "https://studio.example/app", notAnOrigin],
    ["allowed-origin", "studio.example", notAnOrigin],
    ["allowed-origin", "ftp://studio.example", notAnOrigin],
    ["session-path", "session", notAPath],
    ["session-path", "/a session", notAPath],
    ["session-path", "/", notAPath]
  ])("refuses --%s %s", ([flag, value, expected]) =>
    Effect.gen(function* () {
      const { error } = yield* refused(["serve", `--${flag}`, value], { COMFY_HOST_TOKEN: "chosen" })
      assert.instanceOf(error, CliError.ShowHelp)
      const [invalid] = error.errors
      assert.isTrue(Predicate.isTagged(invalid, "InvalidValue"))
      if (Predicate.isTagged(invalid, "InvalidValue")) {
        assert.deepStrictEqual([invalid.option, invalid.value], [flag, value])
        assert.include(invalid.expected, expected ?? "")
      }
    })
  )

  it.effect.each<readonly [host: string, warns: boolean]>([
    ["0.0.0.0", true],
    ["127.example.com", true],
    ["::", true],
    ["LOCALHOST", false],
    ["localhost.", false],
    ["::1", false],
    ["0:0:0:0:0:0:0:1", false],
    ["::ffff:127.0.0.1", false],
    ["127.0.0.2", false]
  ])("--listen %s: %s that it warns that other machines can connect", ([host, warns]) =>
    Effect.gen(function* () {
      const { said } = yield* serve(["--listen", host])
      assert.strictEqual(Array.contains(yield* said, exposed(host)), warns)
    })
  )

  it.effect("--max-payload refuses a larger message by name, and goes on serving", () =>
    Effect.gen(function* () {
      const { url } = yield* serve(["--max-payload", "1024"])
      const client = yield* clientOf(url)
      const started = yield* Latch.make()
      const busy = { "1": { class_type: "Busy", inputs: {} } }
      const run = yield* Effect.forkScoped(
        Stream.runForEach(client("Run", { workflow: busy }), (event) =>
          ComfySchema.RunEvent.guards.Started(event) ? Latch.open(started) : Effect.void
        )
      )
      yield* Latch.await(started)
      const reasonOf = Effect.fnUntraced(function* <A, E, R>(call: Effect.Effect<A, E, R>) {
        const error = yield* Effect.flip(call)
        assert.instanceOf(error, ComfyError.ComfyRequestError)
        return error.reason
      })
      assert.deepStrictEqual(
        yield* reasonOf(client("UploadImage", { image: new Uint8Array(2048), filename: "big.bin" })),
        new ComfyError.ErrorStatus({
          status: 413,
          message:
            "The host closed the connection because this request was larger than it accepts; comfy serve sets that limit with --max-payload"
        })
      )
      // The run on that connection was not refused: ComfyUI still has it, and only the connection was lost.
      assert.deepStrictEqual(yield* reasonOf(Fiber.join(run)), new ComfyError.ComfyUnreachable({}))
      yield* (yield* clientOf(url))("GetSystemStats")
    })
  )

  it.effect(
    "lets a page in with the session cookie alone from its own origin and those allowed, with --cookie-auth",
    () =>
      Effect.gen(function* () {
        const studio = "https://studio.example"
        const { origin, url } = yield* serve([
          "--session-path",
          "/session",
          "--cookie-auth",
          "--allowed-origin",
          studio
        ])
        const cookie = yield* logIn(origin)
        for (const page of [origin, studio]) {
          yield* (yield* clientOf(url, { cookie, origin: page }))("GetSystemStats")
        }
        const http = yield* HttpClient.HttpClient
        const elsewhere = yield* http.execute(
          HttpClientRequest.get(`${origin}/rpc`).pipe(
            HttpClientRequest.setHeaders({ cookie, origin: "https://elsewhere.example" })
          )
        )
        assert.strictEqual(elsewhere.status, 403)
      })
  )

  it.effect("lets no page in with the cookie alone without --cookie-auth", () =>
    Effect.gen(function* () {
      const { origin, url } = yield* serve(["--session-path", "/session"])
      const page = yield* clientOf(url, { cookie: yield* logIn(origin), origin })
      const error = yield* Effect.flip(page("GetSystemStats"))
      assert.instanceOf(error, ComfyError.ComfyRequestError)
      assert.strictEqual(error.status, 401)
    })
  )

  it.effect("--health-endpoints says whether it runs", () =>
    Effect.gen(function* () {
      const { origin } = yield* serve(["--health-endpoints"])
      const http = yield* HttpClient.HttpClient
      const health = yield* http.get(`${origin}/healthz`)
      assert.strictEqual(health.status, 200)
      assert.deepStrictEqual(yield* health.json, { status: "ok", backends: 1 })
    })
  )
})
