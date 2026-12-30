/**
 * `comfy serve`: a single-backend `ComfyHost` or multi-backend `MultiHost` that
 * other processes reach over a WebSocket.
 */
import {
  Array,
  Config,
  Console,
  Effect,
  type FileSystem,
  Layer,
  Option,
  type Path,
  Result,
  Schema,
  String
} from "effect"
import { CliError, Command, Flag } from "effect/cli"
import { type HttpClient, HttpRouter, HttpServer } from "effect/http"
import { NetAddress } from "effect/net"
import type { Socket } from "effect/socket"
import { type ComfyConnection, ComfyHost } from "effect-comfy"
import { PoolSchema } from "effect-comfy/pool"
import { adminToken, comfyBackends, hostToken, parseBackendEntries } from "../internal/config.ts"
import {
  browserAccess,
  BrowserOrigin,
  buildMultiHostLayer,
  HostFileConfig,
  InvalidHostConfig,
  RoutingStrategy,
  SessionPath,
  UserdataTargetSchema
} from "../internal/hostConfig.ts"
import type { Subcommand } from "../internal/subcommand.ts"
import type { Unusable } from "../internal/unusable.ts"

/**
 * Default limit on one WebSocket message, in bytes (32 MiB): fits roughly a
 * 24 MiB upload after JSON base64 encoding while staying well below `ws`'s
 * 100 MiB default.
 */
export const defaultMaxPayload = 32 * 1024 * 1024

/** Where `comfy serve` listens and its WebSocket message limit. */
export interface Address {
  readonly port: number
  readonly host: string
  readonly maxPayload: number
}

/**
 * What `serve` prints when `COMFY_HOST_TOKEN` is unset. It never makes a
 * token up: one printed to the terminal ends up in scrollback and logs.
 */
export const missingToken =
  "comfy serve: set COMFY_HOST_TOKEN to the token callers must send, for example COMFY_HOST_TOKEN=$(openssl rand -base64 32)"

/** `serve` was started without `COMFY_HOST_TOKEN`; it shows `missingToken`. */
export class MissingToken extends Schema.TaggedError<MissingToken, { readonly brand: unique symbol }>()(
  "MissingToken",
  {}
) {
  override get [CliError.userMessage](): string {
    return missingToken
  }
}

/**
 * What `serve` prints when it listens where other machines can connect: the
 * WebSocket it serves is not encrypted, so neither is the token callers send.
 */
export const exposed = (host: string): string =>
  `comfy serve: listening on ${host}, where other machines can connect. Callers send the token unencrypted over ws://, so serve only on a network you trust, or behind a TLS proxy they reach with wss://`

const isLoopbackIp = (ip: NetAddress.IpAddress): boolean =>
  NetAddress.isLoopback(ip) ||
  (NetAddress.isIpv6Address(ip) && Option.exists(NetAddress.fromIpv4Mapped(ip), (v4) => NetAddress.isLoopback(v4)))

// Only another process on this machine can reach a loopback address.
const isLoopback = (host: string): boolean => {
  const lower = String.toLowerCase(host)
  if (lower === "localhost" || lower === "localhost.") {
    return true
  }
  const parsed = NetAddress.ipFromString(lower)
  return Result.isSuccess(parsed) && isLoopbackIp(parsed.success)
}

// What `COMFY_HOST_PORT` takes too (`Config.Port`).
const Port = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }))

// `ws` treats `0` as unlimited, so refuse anything below 1.
const MaxPayload = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))

/**
 * The command, listening with the platform's HTTP server.
 *
 * - Single-backend mode (default, when none of `--backend`, `--config`, or
 *   `COMFY_BACKENDS` is provided): serves `connection` through `ComfyHost`.
 * - Multi-backend mode (`--backend id=url`, `--config <file>`, or
 *   `COMFY_BACKENDS`): serves a `MultiHost` pool with pluggable routing,
 *   circuit breaking, `/healthz` + `/readyz`, optional `/metrics`, durable
 *   prompt directory, and `ClusterRpcs`.
 *
 * Always requires `COMFY_HOST_TOKEN`, bounds each WebSocket message to
 * `maxPayload` bytes (default 32 MiB), and never prints tokens or backend URLs.
 */
export const serve = <E, EN, RN>(options: {
  readonly server: (address: Address) => Layer.Layer<HttpServer.HttpServer, E>
  readonly connection: Layer.Layer<ComfyConnection.ComfyConnection, EN, RN>
}): Subcommand<
  "serve",
  E | EN | Config.ConfigError | MissingToken | InvalidHostConfig | Unusable,
  RN | HttpClient.HttpClient | Socket.WebSocketConstructor | FileSystem.FileSystem | Path.Path
> =>
  Command.make(
    "serve",
    {
      port: Flag.Int("port").pipe(
        Flag.withSchema(Port),
        Flag.withDescription("The port to listen on, from 1 to 65535"),
        Flag.withFallbackConfig(Config.Port("COMFY_HOST_PORT")),
        Flag.withDefault(8189)
      ),
      listen: Flag.String("listen").pipe(
        Flag.withDescription("The address to listen on; 0.0.0.0 lets other machines connect"),
        Flag.withDefault("127.0.0.1")
      ),
      maxPayload: Flag.Int("max-payload").pipe(
        Flag.withSchema(MaxPayload),
        Flag.withDescription("Maximum WebSocket message size in bytes, at least 1"),
        Flag.withFallbackConfig(Config.schema(MaxPayload, "COMFY_HOST_MAX_PAYLOAD")),
        Flag.withDefault(defaultMaxPayload)
      ),
      backend: Flag.String("backend").pipe(
        Flag.withMetavar("id=url"),
        Flag.withDescription("Named backend id=http(s)://url (repeatable); enables multi-backend mode"),
        Flag.atLeast(0)
      ),
      config: Flag.FileSchema("config", HostFileConfig).pipe(
        Flag.withDescription("Multi-backend host config file (.toml, .yaml, .yml, or .json)"),
        Flag.optional
      ),
      routing: Flag.Literals("routing", RoutingStrategy.literals).pipe(
        Flag.withDescription("Multi-backend router: least-loaded, p2c, round-robin, or consistent-hash"),
        Flag.optional
      ),
      storage: Flag.Literals("storage", PoolSchema.StorageMode.literals).pipe(
        Flag.withDescription("Backend storage layout: local or shared"),
        Flag.optional
      ),
      userdataBackend: Flag.String("userdata-backend").pipe(
        Flag.withSchema(UserdataTargetSchema),
        Flag.withDescription('Backend id (or "shared") handling unscoped workflow userdata calls'),
        Flag.optional
      ),
      circuitBreaker: Flag.Boolean("circuit-breaker").pipe(
        Flag.withDescription("Enable per-backend circuit breaking (default true in multi-backend mode)"),
        Flag.optional
      ),
      healthEndpoints: Flag.Boolean("health-endpoints").pipe(
        Flag.withDescription(
          "Mount unauthenticated /healthz and /readyz routes (default true in multi-backend, false in single-backend)"
        ),
        Flag.optional
      ),
      backendRoutes: Flag.Boolean("backend-routes").pipe(
        Flag.withDescription("Mount pinned /backends/:backend/{rpc,images} routes (default true)"),
        Flag.optional
      ),
      cluster: Flag.Boolean("cluster").pipe(
        Flag.withDescription("Mount ClusterRpcs and ClusterAdminRpcs on /rpc (default true)"),
        Flag.optional
      ),
      metrics: Flag.Boolean("metrics").pipe(
        Flag.withDescription(
          "Record Effect metrics and mount unauthenticated GET /metrics in Prometheus format (private scrape networks only; default false)"
        ),
        Flag.optional
      ),
      capabilityFilter: Flag.Boolean("capability-filter").pipe(
        Flag.withDescription("Filter pooled backends by cached /object_info node classes (default false)"),
        Flag.optional
      ),
      promptDirectory: Flag.String("prompt-directory").pipe(
        Flag.withSchema(Schema.NonEmptyString),
        Flag.withDescription(
          'Where to keep which backend has which prompt, so that a prompt sent again after a restart is not made twice: a directory, "auto" (in your state directory, the default with several backends) or "memory", which a restart empties'
        ),
        Flag.optional
      ),
      sessionPath: Flag.String("session-path").pipe(
        Flag.withSchema(SessionPath),
        Flag.withDescription(
          "Route where a browser logs in (POST, with the token) for an HttpOnly session cookie, and out (DELETE), such as /session"
        ),
        Flag.optional
      ),
      cookieAuth: Flag.Boolean("cookie-auth").pipe(
        Flag.withDescription(
          "Let /rpc accept the session cookie in place of the token, for browser pages (default false)"
        ),
        Flag.optional
      ),
      allowedOrigin: Flag.String("allowed-origin").pipe(
        Flag.withSchema(BrowserOrigin),
        Flag.withMetavar("origin"),
        Flag.withDescription(
          "A browser origin besides the host's own, such as https://app.example.com, that may call /rpc and log in (repeatable)"
        ),
        Flag.atLeast(0)
      )
    },
    Effect.fnUntraced(function* ({
      port,
      listen,
      maxPayload,
      backend,
      config,
      routing,
      storage,
      userdataBackend,
      circuitBreaker,
      healthEndpoints,
      backendRoutes,
      cluster,
      metrics,
      capabilityFilter,
      promptDirectory,
      sessionPath,
      cookieAuth,
      allowedOrigin
    }) {
      const token = yield* hostToken
      if (Option.isNone(token)) {
        return yield* new MissingToken()
      }
      // Whatever is served, it keeps ComfyUI's log to the admin.
      const admin = yield* adminToken
      if (!isLoopback(listen)) {
        yield* Console.error(exposed(listen))
      }

      const browser = { cookieAuth, sessionPath, allowedOrigins: allowedOrigin }
      const envBackends = yield* comfyBackends
      const hasCliBackends = Array.isReadonlyArrayNonEmpty(backend)
      const isMulti = hasCliBackends || Option.isSome(config) || Option.isSome(envBackends)
      const announce = Layer.effectDiscard(
        HttpServer.addressFormattedWith((address) =>
          Console.error(`comfy serve: RPC at ${String.replace(address, /^http/, "ws")}/rpc`)
        )
      )

      if (!isMulti) {
        const multiOnlyFlags = Array.getSomes([
          Option.as(routing, "--routing"),
          Option.as(storage, "--storage"),
          Option.as(userdataBackend, "--userdata-backend"),
          Option.as(circuitBreaker, "--circuit-breaker"),
          Option.as(backendRoutes, "--backend-routes"),
          Option.as(cluster, "--cluster"),
          Option.as(metrics, "--metrics"),
          Option.as(capabilityFilter, "--capability-filter"),
          Option.as(promptDirectory, "--prompt-directory")
        ])
        if (Array.isReadonlyArrayNonEmpty(multiOnlyFlags)) {
          return yield* new InvalidHostConfig({
            message: `${Array.join(multiOnlyFlags, ", ")} require multi-backend mode (--backend, --config, or COMFY_BACKENDS)`
          })
        }
        return yield* Layer.launch(
          announce.pipe(
            Layer.provide(
              HttpRouter.serve(
                ComfyHost.layer({
                  token: token.value,
                  adminToken: Option.getOrUndefined(admin),
                  healthEndpoints: Option.getOrUndefined(healthEndpoints),
                  ...browserAccess(browser, undefined)
                }),
                { disableListenLog: true }
              )
            ),
            Layer.provide(options.connection),
            Layer.provide(options.server({ port, host: listen, maxPayload }))
          )
        )
      }

      const cliBackends = hasCliBackends
        ? Option.some(
            yield* Result.match(parseBackendEntries(backend, "--backend"), {
              onFailure: (message) => Effect.fail(new InvalidHostConfig({ message })),
              onSuccess: (record) => Effect.succeed(record)
            })
          )
        : Option.none()
      const multiLayer = yield* buildMultiHostLayer({
        fileConfig: config,
        cliBackends,
        envBackends,
        routing,
        storage,
        userdataBackend,
        circuitBreaker,
        healthEndpoints,
        backendRoutes,
        cluster,
        metrics,
        capabilityFilter,
        promptDirectory,
        port,
        ...browser,
        token: token.value,
        adminToken: admin
      })

      return yield* Layer.launch(
        announce.pipe(
          Layer.provide(HttpRouter.serve(multiLayer, { disableListenLog: true })),
          Layer.provide(options.server({ port, host: listen, maxPayload }))
        )
      )
    })
  ).pipe(
    Command.withDescription(
      "Serve the ComfyUI at COMFYUI_URL, or several (--backend), over a WebSocket. Set COMFY_HOST_TOKEN to the token callers must send; without it the host does not start."
    )
  )
