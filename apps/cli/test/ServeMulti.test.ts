import { NodeServices, NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Config,
  ConfigProvider,
  Context,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Logger,
  Option,
  Path,
  type Record,
  Schedule,
  Schema,
  String
} from "effect"
import { CliError } from "effect/cli"
import { SecureRandom } from "effect/crypto"
import { Cookies, FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { TestClock, TestConsole } from "effect/testing"
import { ComfyClient, ComfyConnection } from "effect-comfy"
import { RpcCli } from "effect-comfy/cli"
import { ClusterClient } from "effect-comfy/host"
import { PoolSchema } from "effect-comfy/pool"
import { FakeComfy } from "effect-comfy/testing"
import * as Cli from "../src/Cli.ts"
import * as Client from "../src/internal/client.ts"
import { MissingHostUrl } from "../src/commands/backends.ts"
import { ReadonlyTemplates } from "../src/commands/mcp.ts"
import { InvalidHostConfig } from "../src/internal/hostConfig.ts"
import { ephemeralLoopbackServer, nodeServer } from "./nodeServer.ts"

const BaseEnv = Layer.mergeAll(
  FetchHttpClient.layer,
  NodeSocket.layerWebSocketConstructor,
  NodeServices.layer,
  TestConsole.layer,
  SecureRandom.layerWebCrypto,
  Layer.succeed(Logger.LogToStderr, true)
)

const server = ({ host, maxPayload }: Cli.Address) => nodeServer({ host, maxPayload })

const configured = Cli.run({
  version: "0.0.0",
  server,
  client: Client.layerClient,
  logClient: Client.layerLogClient,
  connection: Client.layerConnection
})

const withConfig = (config: Record<string, string>) =>
  Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(config))

const makeFakeBackend = Layer.build(
  FakeComfy.layer.pipe(Layer.provide(ephemeralLoopbackServer()), Layer.provide(NodeSocket.layerWebSocketConstructor))
).pipe(
  Effect.map((ctx) => ({
    fake: Context.get(ctx, FakeComfy.Fake),
    connection: Context.get(ctx, ComfyConnection.ComfyConnection)
  }))
)

const stdoutLines = Effect.map(TestConsole.logLines, (lines) => Array.map(lines, (line) => String.String(line)))
const stderrLines = Effect.map(TestConsole.errorLines, (lines) => Array.map(lines, (line) => String.String(line)))

const awaitRpcUrl = (fromIndex: number) =>
  stderrLines.pipe(
    Effect.flatMap((lines) =>
      Effect.fromOption(
        Array.findFirst(Array.drop(lines, fromIndex), (line) => String.startsWith(line, "comfy serve: RPC at "))
      )
    ),
    Effect.map((line) => String.replace(line, "comfy serve: RPC at ", "")),
    Effect.retry({ times: 200, schedule: Schedule.spaced("25 millis") }),
    TestClock.withLive
  )

const decodeSnapshots = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.toCodecJson(Schema.Array(PoolSchema.BackendSnapshot)))
)

const awaitAllHealthy = (rpcUrl: string, token: string) =>
  Effect.gen(function* () {
    const listStart = (yield* stdoutLines).length
    yield* configured(["backends", "list-backends"]).pipe(
      withConfig({ COMFY_HOST_URL: rpcUrl, COMFY_HOST_TOKEN: token })
    )
    const snaps = yield* decodeSnapshots(Option.getOrElse(Array.get(yield* stdoutLines, listStart), () => ""))
    return Array.every(snaps, (snap) => PoolSchema.BackendHealth.guards.Healthy(snap.health))
      ? snaps
      : yield* Effect.fail("still-probing" as const)
  }).pipe(Effect.retry({ times: 100, schedule: Schedule.spaced("20 millis") }), TestClock.withLive)

layer(BaseEnv, { buildPerTest: true })("multi-backend comfy serve, client routing flags, and comfy backends", (it) => {
  it.effect("serve --backend k=v serves MultiHost, /healthz, /readyz, client --backend, and comfy backends", () =>
    Effect.gen(function* () {
      const a = yield* makeFakeBackend
      const b = yield* makeFakeBackend
      const before = (yield* stderrLines).length

      const serveFiber = yield* Effect.forkScoped(
        configured([
          "serve",
          "--backend",
          `gpu-0=${a.connection.baseUrl.href}`,
          "--backend",
          `gpu-1=${b.connection.baseUrl.href}`
        ]).pipe(
          withConfig({
            COMFY_HOST_TOKEN: "user-tok",
            COMFY_HOST_ADMIN_TOKEN: "admin-tok",
            // Broken COMFYUI_URL proves multi-backend serve never builds the single-backend connection.
            COMFYUI_URL: "not-a-valid-url"
          })
        )
      )

      const rpcUrl = yield* awaitRpcUrl(before)
      const httpBase = String.replace(String.replace(rpcUrl, /^ws/, "http"), /\/rpc$/, "")

      // Neither tokens nor backend URLs are printed to stderr.
      const printed = Array.join(yield* stderrLines, "\n")
      assert.isFalse(String.includes(printed, "user-tok"))
      assert.isFalse(String.includes(printed, "admin-tok"))
      assert.isFalse(String.includes(printed, a.connection.baseUrl.host))
      assert.isFalse(String.includes(printed, b.connection.baseUrl.host))

      // Unauthenticated /healthz and /readyz answer cleanly.
      const http = yield* HttpClient.HttpClient
      const health = yield* http.get(`${httpBase}/healthz`)
      assert.strictEqual(health.status, 200)
      assert.deepStrictEqual(yield* health.json, { status: "ok", backends: 2 })
      const ready = yield* http.get(`${httpBase}/readyz`)
      assert.strictEqual(ready.status, 200)
      assert.deepStrictEqual(yield* ready.json, { status: "ready", ready: 2, total: 2 })

      // Client --backend routes get-system-stats to the chosen backend.
      const logStart = (yield* stdoutLines).length
      yield* configured(["get-system-stats", "--backend", "gpu-0"]).pipe(
        withConfig({ COMFY_HOST_URL: rpcUrl, COMFY_HOST_TOKEN: "user-tok" })
      )
      const statsLine = Option.getOrElse(Array.get(yield* stdoutLines, logStart), () => "")
      assert.include(statsLine, "RTX 4090")

      // A wrong or missing COMFY_HOST_TOKEN is refused before the WebSocket
      // opens, and the CLI still says the host refused the token.
      for (const config of [{ COMFY_HOST_URL: rpcUrl, COMFY_HOST_TOKEN: "wrong-tok" }, { COMFY_HOST_URL: rpcUrl }]) {
        const refusedStart = (yield* stderrLines).length
        const refused = yield* Effect.flip(configured(["get-system-stats"]).pipe(withConfig(config)))
        assert.instanceOf(refused, RpcCli.ProcedureFailed)
        const refusal = Array.join(Array.drop(yield* stderrLines, refusedStart), "\n")
        assert.include(refusal, "The ComfyUI host refused the token")
        assert.include(refusal, '"status": 401')
      }

      // COMFY_BACKEND env var also targets a backend when --backend flag is omitted.
      const envStart = (yield* stdoutLines).length
      yield* configured(["get-system-stats"]).pipe(
        withConfig({ COMFY_HOST_URL: rpcUrl, COMFY_HOST_TOKEN: "user-tok", COMFY_BACKEND: "gpu-1" })
      )
      const envStatsLine = Option.getOrElse(Array.get(yield* stdoutLines, envStart), () => "")
      assert.include(envStatsLine, "RTX 4090")

      // `comfy backends list-backends` uses COMFY_HOST_TOKEN and returns both backends.
      const listStart = (yield* stdoutLines).length
      yield* configured(["backends", "list-backends"]).pipe(
        withConfig({ COMFY_HOST_URL: rpcUrl, COMFY_HOST_TOKEN: "user-tok" })
      )
      const listLine = Option.getOrElse(Array.get(yield* stdoutLines, listStart), () => "")
      const snapshots = yield* decodeSnapshots(listLine)
      assert.deepStrictEqual(
        Array.map(snapshots, (s) => s.id),
        [PoolSchema.BackendId.make("gpu-0"), PoolSchema.BackendId.make("gpu-1")]
      )

      // `comfy backends list-backends` works with ONLY COMFY_HOST_ADMIN_TOKEN too (and ignores malformed admin token when user token is set).
      const adminListStart = (yield* stdoutLines).length
      yield* configured(["backends", "list-backends"]).pipe(
        withConfig({ COMFY_HOST_URL: rpcUrl, COMFY_HOST_ADMIN_TOKEN: "admin-tok" })
      )
      const adminSnapshots = yield* decodeSnapshots(
        Option.getOrElse(Array.get(yield* stdoutLines, adminListStart), () => "")
      )
      assert.strictEqual(adminSnapshots.length, 2)

      const userListWithBadAdmin = (yield* stdoutLines).length
      yield* configured(["backends", "list-backends"]).pipe(
        withConfig({
          COMFY_HOST_URL: rpcUrl,
          COMFY_HOST_TOKEN: "user-tok",
          COMFY_HOST_ADMIN_TOKEN: " bad-token-with-space "
        })
      )
      assert.strictEqual(
        (yield* decodeSnapshots(Option.getOrElse(Array.get(yield* stdoutLines, userListWithBadAdmin), () => "")))
          .length,
        2
      )

      // Destructive `drain-backend` refuses without `--yes` (even without COMFY_HOST_URL).
      const needYes = yield* Effect.flip(configured(["backends", "drain-backend", "--backend-id", "gpu-1"]))
      assert.instanceOf(needYes, RpcCli.ConfirmationRequired)

      // With only regular token, `drain-backend --yes` fails with ProcedureFailed (Unauthorized).
      const wrongAdmin = yield* Effect.flip(
        configured(["backends", "drain-backend", "--backend-id", "gpu-1", "--yes"]).pipe(
          withConfig({ COMFY_HOST_URL: rpcUrl, COMFY_HOST_TOKEN: "user-tok" })
        )
      )
      assert.instanceOf(wrongAdmin, RpcCli.ProcedureFailed)

      // With COMFY_HOST_ADMIN_TOKEN, `drain-backend --yes` drains gpu-1 and `/readyz` drops to ready: 1.
      yield* configured(["backends", "drain-backend", "--backend-id", "gpu-1", "--yes"]).pipe(
        withConfig({
          COMFY_HOST_URL: rpcUrl,
          COMFY_HOST_TOKEN: "user-tok",
          COMFY_HOST_ADMIN_TOKEN: "admin-tok"
        })
      )
      const partialReady = yield* http.get(`${httpBase}/readyz`)
      assert.deepStrictEqual(yield* partialReady.json, { status: "ready", ready: 1, total: 2 })

      // `subscribe-logs` sends the admin token, which alone opens ComfyUI's log.
      yield* b.fake.log("held\n")
      const readLog = ["subscribe-logs", "--backlog", "--backend", "gpu-1"]
      const logRefused = yield* Effect.flip(
        configured(readLog).pipe(withConfig({ COMFY_HOST_URL: rpcUrl, COMFY_HOST_TOKEN: "user-tok" }))
      )
      assert.instanceOf(logRefused, RpcCli.ProcedureFailed)
      for (const tokens of [
        { COMFY_HOST_TOKEN: "user-tok", COMFY_HOST_ADMIN_TOKEN: "admin-tok" },
        { COMFY_HOST_ADMIN_TOKEN: "admin-tok" }
      ]) {
        const logLines = (yield* stdoutLines).length
        const following = yield* Effect.forkChild(
          configured(readLog).pipe(withConfig({ COMFY_HOST_URL: rpcUrl, ...tokens }))
        )
        while ((yield* stdoutLines).length === logLines) {
          yield* Effect.yieldNow
        }
        assert.include(
          Option.getOrElse(Array.get(yield* stdoutLines, logLines), () => ""),
          "held"
        )
        yield* Fiber.interrupt(following)
      }

      // Any other command keeps the admin token to itself, and is refused without the host's.
      const listFolders = (tokens: Record<string, string>) =>
        configured(["list-model-folders"]).pipe(withConfig({ COMFY_HOST_URL: rpcUrl, ...tokens }))
      yield* listFolders({ COMFY_HOST_TOKEN: "user-tok", COMFY_HOST_ADMIN_TOKEN: "admin-tok" })
      yield* Effect.flip(listFolders({ COMFY_HOST_ADMIN_TOKEN: "admin-tok" }))

      // `undrain-backend --yes` restores readiness to 2/2.
      yield* configured(["backends", "undrain-backend", "--backend-id", "gpu-1", "--yes"]).pipe(
        withConfig({ COMFY_HOST_URL: rpcUrl, COMFY_HOST_ADMIN_TOKEN: "admin-tok" })
      )
      const restoredReady = yield* http.get(`${httpBase}/readyz`)
      assert.deepStrictEqual(yield* restoredReady.json, { status: "ready", ready: 2, total: 2 })

      // `reset-circuit --yes` succeeds with admin token.
      yield* configured(["backends", "reset-circuit", "--backend-id", "gpu-0", "--yes"]).pipe(
        withConfig({ COMFY_HOST_URL: rpcUrl, COMFY_HOST_ADMIN_TOKEN: "admin-tok" })
      )

      yield* Fiber.interrupt(serveFiber)
    }).pipe(Effect.scoped)
  )

  it.effect("serve --config loads a TOML file via Flag.FileSchema with weights, tags, and routing", () =>
    Effect.gen(function* () {
      const a = yield* makeFakeBackend
      const b = yield* makeFakeBackend
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped()
      const configPath = path.join(dir, "host.toml")
      const toml = Array.join(
        [
          'routing = "round-robin"',
          'storage = "local"',
          "healthCheckIntervalSeconds = false",
          "",
          "[backends.gpu-0]",
          `url = "${a.connection.baseUrl.href}"`,
          "weight = 2",
          'tags = ["a100", "flux"]',
          "",
          "[backends.gpu-1]",
          `url = "${b.connection.baseUrl.href}"`,
          "weight = 1",
          'tags = ["4090", "sdxl"]'
        ],
        "\n"
      )
      yield* fs.writeFileString(configPath, toml)

      const before = (yield* stderrLines).length
      const serveFiber = yield* Effect.forkScoped(
        configured(["serve", "--config", configPath]).pipe(withConfig({ COMFY_HOST_TOKEN: "toml-tok" }))
      )
      const rpcUrl = yield* awaitRpcUrl(before)

      // ListBackends reflects parsed weights and tags from the TOML config.
      const listStart = (yield* stdoutLines).length
      yield* configured(["backends", "list-backends"]).pipe(
        withConfig({ COMFY_HOST_URL: rpcUrl, COMFY_HOST_TOKEN: "toml-tok" })
      )
      const listLine = Option.getOrElse(Array.get(yield* stdoutLines, listStart), () => "")
      const snapshots = yield* decodeSnapshots(listLine)
      assert.strictEqual(snapshots.length, 2)
      assert.strictEqual(snapshots[0]?.weight, 2)
      assert.deepStrictEqual(snapshots[0]?.tags, [
        PoolSchema.BackendTag.make("a100"),
        PoolSchema.BackendTag.make("flux")
      ])
      assert.strictEqual(snapshots[1]?.weight, 1)

      // Client --tags routes to matching backend.
      const objStart = (yield* stdoutLines).length
      yield* configured(["get-object-info", "--tags", "a100,flux"]).pipe(
        withConfig({ COMFY_HOST_URL: rpcUrl, COMFY_HOST_TOKEN: "toml-tok" })
      )
      const objLine = Option.getOrElse(Array.get(yield* stdoutLines, objStart), () => "")
      assert.isTrue(objLine.length > 2)

      yield* Fiber.interrupt(serveFiber)
    }).pipe(Effect.scoped)
  )

  it.effect("serve --config takes the browser settings, and --allowed-origin replaces the file's origins", () =>
    Effect.gen(function* () {
      const backend = yield* makeFakeBackend
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const http = yield* HttpClient.HttpClient
      const configPath = path.join(yield* fs.makeTempDirectoryScoped(), "host.toml")
      yield* fs.writeFileString(
        configPath,
        Array.join(
          [
            "cookieAuth = true",
            'sessionPath = "/session"',
            'allowedOrigins = ["https://studio.example"]',
            "healthCheckIntervalSeconds = false",
            "",
            "[backends.gpu-0]",
            `url = "${backend.connection.baseUrl.href}"`
          ],
          "\n"
        )
      )
      // Which pages' origins the host lets call /rpc with the session cookie alone.
      const callableFrom = (args: ReadonlyArray<string>, pages: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const before = (yield* stderrLines).length
          const serving = yield* Effect.forkScoped(
            configured(["serve", "--config", configPath, ...args]).pipe(withConfig({ COMFY_HOST_TOKEN: "file-tok" }))
          )
          const url = yield* awaitRpcUrl(before)
          const origin = new URL(String.replace(url, /^ws/, "http")).origin
          const login = yield* http.execute(
            HttpClientRequest.post(`${origin}/session`).pipe(
              HttpClientRequest.setHeader("origin", origin),
              HttpClientRequest.setHeader("authorization", "Bearer file-tok")
            )
          )
          assert.strictEqual(login.status, 204)
          const cookie = Cookies.toCookieHeader(login.cookies)
          const callable = yield* Effect.filter(
            [origin, ...pages],
            Effect.fnUntraced(function* (page) {
              const browser = yield* Layer.build(
                ClusterClient.layerComfyClient({ url, headers: { cookie, origin: page } })
              )
              const answer = yield* Effect.exit(Context.get(browser, ComfyClient.ComfyClient)("GetSystemStats"))
              return Exit.isSuccess(answer)
            })
          )
          yield* Fiber.interrupt(serving)
          return Array.map(callable, (page) => (page === origin ? "own" : page))
        })
      const pages = ["https://studio.example", "https://other.example"]
      assert.deepStrictEqual(yield* callableFrom([], pages), ["own", "https://studio.example"])
      assert.deepStrictEqual(yield* callableFrom(["--allowed-origin", "https://other.example"], pages), [
        "own",
        "https://other.example"
      ])
    }).pipe(Effect.scoped)
  )

  it.effect("backends reports a host it cannot reach as the host's failure, not ComfyUI's", () =>
    Effect.gen(function* () {
      for (const command of [
        ["backends", "list-backends"],
        ["backends", "drain-backend", "--backend-id", "gpu-1", "--yes"]
      ]) {
        const before = (yield* stderrLines).length
        const error = yield* Effect.flip(
          configured(command).pipe(withConfig({ COMFY_HOST_URL: "ws://127.0.0.1:1/rpc", COMFY_HOST_TOKEN: "tok" }))
        )
        assert.instanceOf(error, RpcCli.ProcedureFailed)
        const printed = Array.join(Array.drop(yield* stderrLines, before), "\n")
        assert.include(printed, '"_tag": "RpcClientError"')
        assert.notInclude(printed, "ComfyUnreachable")
      }
    }).pipe(Effect.scoped)
  )

  it.effect(
    "serve reads COMFY_BACKENDS env var and backends fails with MissingHostUrl when COMFY_HOST_URL is unset",
    () =>
      Effect.gen(function* () {
        const missing = yield* Effect.flip(configured(["backends", "list-backends"]).pipe(withConfig({})))
        assert.instanceOf(missing, MissingHostUrl)

        const a = yield* makeFakeBackend
        const b = yield* makeFakeBackend
        const before = (yield* stderrLines).length
        const serveFiber = yield* Effect.forkScoped(
          configured(["serve"]).pipe(
            withConfig({
              COMFY_HOST_TOKEN: "env-tok",
              COMFY_BACKENDS: `gpu-0=${a.connection.baseUrl.href},gpu-1=${b.connection.baseUrl.href}`
            })
          )
        )
        const rpcUrl = yield* awaitRpcUrl(before)

        const listStart = (yield* stdoutLines).length
        yield* configured(["backends", "list-backends"]).pipe(
          withConfig({ COMFY_HOST_URL: rpcUrl, COMFY_HOST_TOKEN: "env-tok" })
        )
        const snapshots = yield* decodeSnapshots(Option.getOrElse(Array.get(yield* stdoutLines, listStart), () => ""))
        assert.strictEqual(snapshots.length, 2)

        yield* Fiber.interrupt(serveFiber)
      }).pipe(Effect.scoped)
  )

  it.effect(
    "rejects multi-backend flags in single-backend mode, hides URLs on malformed COMFY_BACKENDS, and keeps COMFY_BACKEND lazy",
    () =>
      Effect.gen(function* () {
        // Single-backend serve accepts --health-endpoints directly via ComfyHost.
        const single = yield* makeFakeBackend
        const beforeSingle = (yield* stderrLines).length
        const singleFiber = yield* Effect.forkScoped(
          configured(["serve", "--health-endpoints"]).pipe(
            withConfig({ COMFY_HOST_TOKEN: "single-tok", COMFYUI_URL: single.connection.baseUrl.href })
          )
        )
        const singleRpc = yield* awaitRpcUrl(beforeSingle)
        const singleBase = String.replace(String.replace(singleRpc, /^ws/, "http"), /\/rpc$/, "")
        const http = yield* HttpClient.HttpClient
        const singleHealth = yield* http.get(`${singleBase}/healthz`)
        assert.strictEqual(singleHealth.status, 200)
        assert.deepStrictEqual(yield* singleHealth.json, { status: "ok", backends: 1 })
        yield* Fiber.interrupt(singleFiber)

        // Multi-backend-only flags fail fast in single-backend mode.
        const multiFlagErr = yield* Effect.flip(
          configured(["serve", "--routing", "round-robin", "--metrics", "--capability-filter"]).pipe(
            withConfig({ COMFY_HOST_TOKEN: "tok" })
          )
        )
        assert.instanceOf(multiFlagErr, InvalidHostConfig)
        assert.include(multiFlagErr.message, "--routing")
        assert.include(multiFlagErr.message, "--metrics")
        assert.include(multiFlagErr.message, "--capability-filter")

        // Omitting `id=` before a URL containing `?k=v` never echoes credentials or hostnames in ConfigError.
        const badEnvErr = yield* Effect.flip(
          configured(["serve"]).pipe(
            withConfig({
              COMFY_HOST_TOKEN: "tok",
              COMFY_BACKENDS: "http://secretuser:secretpass@internal-gpu.lan:8188/?mode=fast"
            })
          )
        )
        const formatted = String.String(badEnvErr)
        assert.isFalse(String.includes(formatted, "secretpass"))
        assert.isFalse(String.includes(formatted, "internal-gpu.lan"))

        // Offline/failing commands like `mcp --readonly draw.json` never eagerly evaluate COMFY_BACKEND.
        const mcpErr = yield* Effect.flip(
          configured(["mcp", "--readonly", "draw.json"]).pipe(withConfig({ COMFY_BACKEND: "INVALID UPPER" }))
        )
        assert.instanceOf(mcpErr, ReadonlyTemplates)
      }).pipe(Effect.scoped)
  )

  it.effect("serve --routing consistent-hash --metrics --capability-filter --prompt-directory serves /metrics", () =>
    Effect.gen(function* () {
      const a = yield* makeFakeBackend
      const b = yield* makeFakeBackend
      const fs = yield* FileSystem.FileSystem
      const dir = yield* fs.makeTempDirectoryScoped()
      const before = (yield* stderrLines).length

      const serveFiber = yield* Effect.forkScoped(
        configured([
          "serve",
          "--backend",
          `gpu-0=${a.connection.baseUrl.href}`,
          "--backend",
          `gpu-1=${b.connection.baseUrl.href}`,
          "--routing",
          "consistent-hash",
          "--metrics",
          "--capability-filter",
          "--prompt-directory",
          dir
        ]).pipe(withConfig({ COMFY_HOST_TOKEN: "phase4-tok" }))
      )

      const rpcUrl = yield* awaitRpcUrl(before)
      const httpBase = String.replace(String.replace(rpcUrl, /^ws/, "http"), /\/rpc$/, "")

      // Execute one RPC so metrics record a route decision.
      yield* configured(["get-object-info"]).pipe(
        withConfig({ COMFY_HOST_URL: rpcUrl, COMFY_HOST_TOKEN: "phase4-tok" })
      )

      // GET /metrics returns Prometheus exposition format with zero backend URL leakage.
      const http = yield* HttpClient.HttpClient
      const metricsRes = yield* http.get(`${httpBase}/metrics`)
      assert.strictEqual(metricsRes.status, 200)
      const body = yield* metricsRes.text
      assert.include(body, "comfy_host_routes_total")
      assert.include(body, "comfy_backend_healthy")
      assert.isFalse(String.includes(body, a.connection.baseUrl.host))
      assert.isFalse(String.includes(body, b.connection.baseUrl.host))
      assert.isFalse(String.includes(body, "phase4-tok"))

      yield* Fiber.interrupt(serveFiber)
    }).pipe(Effect.scoped)
  )

  it.effect(
    "validates --backend without echoing URLs or [object Object], rejects duplicates and empty --prompt-directory",
    () =>
      Effect.gen(function* () {
        // Malformed --backend URL with credentials never echoes host/password or "[object Object]".
        for (const badSpec of [
          "gpu-0=ftp://secretuser:secretpass@internal-gpu.lan:8188",
          "http://secretuser:secretpass@internal-gpu.lan:8188/?mode=fast"
        ]) {
          const err = yield* Effect.flip(
            configured(["serve", "--backend", badSpec]).pipe(withConfig({ COMFY_HOST_TOKEN: "tok" }))
          )
          assert.instanceOf(err, InvalidHostConfig)
          const formatted = String.String(err)
          assert.isFalse(String.includes(formatted, "[object Object]"))
          assert.isFalse(String.includes(formatted, "secretpass"))
          assert.isFalse(String.includes(formatted, "internal-gpu.lan"))
        }

        // Duplicate --backend ids fail fast with InvalidHostConfig instead of silently overwriting.
        const dupErr = yield* Effect.flip(
          configured([
            "serve",
            "--backend",
            "gpu-0=http://127.0.0.1:8188",
            "--backend",
            "gpu-0=http://127.0.0.1:8189"
          ]).pipe(withConfig({ COMFY_HOST_TOKEN: "tok" }))
        )
        assert.instanceOf(dupErr, InvalidHostConfig)
        assert.include(dupErr.message, "gpu-0")

        // Empty --prompt-directory is rejected by Flag schema.
        const emptyDirErr = yield* Effect.flip(
          configured(["serve", "--backend", "gpu-0=http://127.0.0.1:8188", "--prompt-directory", ""]).pipe(
            withConfig({ COMFY_HOST_TOKEN: "tok" })
          )
        )
        assert.isTrue(CliError.isCliError(emptyDirErr))
      }).pipe(Effect.scoped)
  )

  it.effect(
    "reads COMFY_HOST_ADMIN_TOKEN when cluster is disabled too, composes backend-less --config with env/CLI + initialProbe, and supports client --affinity",
    () =>
      Effect.gen(function* () {
        const a = yield* makeFakeBackend
        const b = yield* makeFakeBackend
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dir = yield* fs.makeTempDirectoryScoped()

        // 1) A malformed COMFY_HOST_ADMIN_TOKEN fails with --no-cluster too: ignored, ComfyUI's log would be open.
        const malformed = yield* Effect.flip(
          configured(["serve", "--backend", `gpu-0=${a.connection.baseUrl.href}`, "--no-cluster"]).pipe(
            withConfig({ COMFY_HOST_TOKEN: "nocluster-tok", COMFY_HOST_ADMIN_TOKEN: " bad admin token " })
          )
        )
        assert.instanceOf(malformed, Config.ConfigError)
        const beforeNoCluster = (yield* stderrLines).length
        const noClusterFiber = yield* Effect.forkScoped(
          configured(["serve", "--backend", `gpu-0=${a.connection.baseUrl.href}`, "--no-cluster"]).pipe(
            withConfig({
              COMFY_HOST_TOKEN: "nocluster-tok",
              COMFY_HOST_ADMIN_TOKEN: "nocluster-admin"
            })
          )
        )
        yield* awaitRpcUrl(beforeNoCluster)
        yield* Fiber.interrupt(noClusterFiber)

        // 2) --config without [backends] + initialProbe = true falls back to COMFY_BACKENDS and probes immediately.
        const envConfigPath = path.join(dir, "policy-only.toml")
        yield* fs.writeFileString(
          envConfigPath,
          Array.join(['routing = "consistent-hash"', "healthCheckIntervalSeconds = false", "initialProbe = true"], "\n")
        )
        const beforeEnvConfig = (yield* stderrLines).length
        const envConfigFiber = yield* Effect.forkScoped(
          configured(["serve", "--config", envConfigPath]).pipe(
            withConfig({
              COMFY_HOST_TOKEN: "cfg-tok",
              COMFY_BACKENDS: `gpu-0=${a.connection.baseUrl.href},gpu-1=${b.connection.baseUrl.href}`
            })
          )
        )
        const rpcUrl = yield* awaitRpcUrl(beforeEnvConfig)

        const snapshots = yield* awaitAllHealthy(rpcUrl, "cfg-tok")
        assert.strictEqual(snapshots.length, 2)
        assert.isTrue(Array.every(snapshots, (snap) => PoolSchema.BackendHealth.guards.Healthy(snap.health)))

        // 3) Client --affinity suppresses ambient COMFY_BACKEND and routes cleanly through consistent-hash.
        const affinityStart = (yield* stdoutLines).length
        yield* configured(["get-object-info", "--affinity", "ckpt:flux-dev"]).pipe(
          withConfig({
            COMFY_HOST_URL: rpcUrl,
            COMFY_HOST_TOKEN: "cfg-tok",
            COMFY_BACKEND: "nonexistent-gpu"
          })
        )
        assert.isTrue(Option.getOrElse(Array.get(yield* stdoutLines, affinityStart), () => "").length > 2)

        // Empty --affinity is rejected.
        const emptyAffinityErr = yield* Effect.flip(
          configured(["get-object-info", "--affinity", ""]).pipe(
            withConfig({ COMFY_HOST_URL: rpcUrl, COMFY_HOST_TOKEN: "cfg-tok" })
          )
        )
        assert.isTrue(CliError.isCliError(emptyAffinityErr))

        yield* Fiber.interrupt(envConfigFiber)

        // 4) --config with cluster = false + no [backends] combines with --backend.
        const noClusterCfgPath = path.join(dir, "no-cluster.toml")
        yield* fs.writeFileString(
          noClusterCfgPath,
          Array.join(["cluster = false", "healthCheckIntervalSeconds = false"], "\n")
        )
        const beforeCliConfig = (yield* stderrLines).length
        const cliConfigFiber = yield* Effect.forkScoped(
          configured(["serve", "--config", noClusterCfgPath, "--backend", `gpu-0=${a.connection.baseUrl.href}`]).pipe(
            withConfig({
              COMFY_HOST_TOKEN: "cfg-cli-tok",
              COMFY_HOST_ADMIN_TOKEN: "cfg-cli-admin"
            })
          )
        )
        yield* awaitRpcUrl(beforeCliConfig)
        yield* Fiber.interrupt(cliConfigFiber)
      }).pipe(Effect.scoped)
  )
})
