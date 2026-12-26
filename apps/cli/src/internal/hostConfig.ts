/**
 * Multi-backend host configuration schema (loaded via `Flag.FileSchema` from
 * TOML, YAML, or JSON) and layer assembly for `comfy serve`.
 */
import {
  Array,
  Duration,
  Effect,
  type FileSystem,
  Layer,
  Match,
  Option,
  Path,
  type PlatformError,
  Predicate,
  Record,
  type Redacted,
  Schema
} from "effect"
import { CliError } from "effect/cli"
import type { HttpClient, HttpRouter } from "effect/http"
import { CircuitBreaker, KeyValueStore, UserDirectories } from "effect/persistence"
import type { Socket } from "effect/socket"
import { HostObservability, MultiHost } from "effect-comfy/host"
import { ComfyBackends, ComfyRouter, PoolSchema, PromptDirectory } from "effect-comfy/pool"
import { HttpUrlFromString } from "./config.ts"

const PositiveFinite = Schema.Finite.check(Schema.isGreaterThan(0))
const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0))

/** Routing strategy selectable via `--routing` or config file. */
export const RoutingStrategy = Schema.Literals(["least-loaded", "p2c", "round-robin", "consistent-hash"])

/** @since 0.0.3 */
export type RoutingStrategy = typeof RoutingStrategy.Type

/** One backend entry inside a `comfy serve --config` file. */
export const BackendFileEntry = Schema.Struct({
  url: HttpUrlFromString,
  user: Schema.optional(Schema.NonEmptyString),
  weight: Schema.optional(PositiveFinite),
  tags: Schema.optional(Schema.Array(PoolSchema.BackendTag)),
  maxQueueDepth: Schema.optional(PositiveInt),
  eagerConnect: Schema.optional(Schema.Boolean)
})

/** Circuit breaker section inside a `comfy serve --config` file. */
export const CircuitBreakerFileConfig = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  consecutiveFailures: Schema.optional(PositiveInt),
  openSeconds: Schema.optional(PositiveFinite)
})

/** Target backend for unscoped userdata procedures (`BackendId` or `"shared"`). */
export const UserdataTargetSchema = Schema.Union([PoolSchema.BackendId, Schema.Literal("shared")])

const decodeHttpUrl = Schema.decodeUnknownOption(HttpUrlFromString)

// What `ComfyHost` takes as an origin; it dies on anything else, which a
// person typing a flag should hear about as a usage error instead.
const isOrigin = (raw: string): boolean =>
  Option.exists(
    decodeHttpUrl(raw),
    (url) => url.pathname === "/" && url.search === "" && url.hash === "" && url.username === "" && url.password === ""
  )

/** A browser page's origin, for `allowedOrigins`: `http(s)://host[:port]`, with no path. */
export const BrowserOrigin = Schema.String.check(
  Schema.makeFilter(
    (raw) =>
      isOrigin(raw) ||
      "must be an http:// or https:// origin with no path, query or fragment, such as https://app.example.com"
  )
)

/** The route where a browser logs in and out (`sessionPath`), such as `/session`. */
export const SessionPath = Schema.String.check(
  Schema.makeFilter((path) => /^(?:\/[\w.~-]+)+$/.test(path) || "must be a path such as /session")
).pipe(Schema.decodeTo(Schema.TemplateLiteral(["/", Schema.String])))

/** Full schema accepted by `comfy serve --config <file>` (`.toml`, `.yaml`, `.yml`, or `.json`). */
export const HostFileConfig = Schema.Struct({
  routing: Schema.optional(RoutingStrategy),
  storage: Schema.optional(PoolSchema.StorageMode),
  userdataBackend: Schema.optional(UserdataTargetSchema),
  backendRoutes: Schema.optional(Schema.Boolean),
  healthEndpoints: Schema.optional(Schema.Boolean),
  cluster: Schema.optional(Schema.Boolean),
  metrics: Schema.optional(Schema.Boolean),
  capabilityFilter: Schema.optional(Schema.Boolean),
  promptDirectory: Schema.optional(Schema.NonEmptyString),
  cookieAuth: Schema.optional(Schema.Boolean),
  sessionPath: Schema.optional(SessionPath),
  allowedOrigins: Schema.optional(Schema.Array(BrowserOrigin)),
  healthCheckIntervalSeconds: Schema.optional(Schema.Union([PositiveFinite, Schema.Literal(false)])),
  healthCheckTimeoutSeconds: Schema.optional(PositiveFinite),
  unhealthyThreshold: Schema.optional(PositiveInt),
  initialProbe: Schema.optional(Schema.Boolean),
  circuitBreaker: Schema.optional(Schema.Union([Schema.Boolean, CircuitBreakerFileConfig])),
  backends: Schema.optional(Schema.Record(PoolSchema.BackendId, BackendFileEntry))
})

/** @since 0.0.3 */
export type HostFileConfig = typeof HostFileConfig.Type

/** Invalid multi-backend configuration (for example empty backends or unknown `userdataBackend`). */
export class InvalidHostConfig extends Schema.TaggedError<InvalidHostConfig, { readonly brand: unique symbol }>()(
  "InvalidHostConfig",
  { message: Schema.String }
) {
  override get [CliError.userMessage](): string {
    return `comfy serve: ${this.message}`
  }
}

/** The flags of `comfy serve` that let a browser page call the host. */
export interface BrowserFlags {
  readonly cookieAuth: Option.Option<boolean>
  readonly sessionPath: Option.Option<typeof SessionPath.Type>
  readonly allowedOrigins: ReadonlyArray<string>
}

/**
 * The host's browser options: a flag wins over the config file, and
 * `--allowed-origin` replaces the file's list rather than adding to it.
 */
export const browserAccess = (flags: BrowserFlags, file: HostFileConfig | undefined) => ({
  cookieAuth: Option.getOrElse(flags.cookieAuth, () => file?.cookieAuth),
  sessionPath: Option.getOrElse(flags.sessionPath, () => file?.sessionPath),
  allowedOrigins: Array.isReadonlyArrayNonEmpty(flags.allowedOrigins) ? flags.allowedOrigins : file?.allowedOrigins
})

/** CLI overrides passed to `comfy serve` alongside an optional config file and `COMFY_BACKENDS`. */
export interface MultiServeOverrides extends BrowserFlags {
  readonly fileConfig: Option.Option<HostFileConfig>
  readonly cliBackends: Option.Option<Readonly<Record<PoolSchema.BackendId, URL>>>
  readonly envBackends: Option.Option<Readonly<Record<PoolSchema.BackendId, URL>>>
  readonly routing: Option.Option<RoutingStrategy>
  readonly storage: Option.Option<PoolSchema.StorageMode>
  readonly userdataBackend: Option.Option<PoolSchema.BackendId | "shared">
  readonly circuitBreaker: Option.Option<boolean>
  readonly healthEndpoints: Option.Option<boolean>
  readonly backendRoutes: Option.Option<boolean>
  readonly cluster: Option.Option<boolean>
  readonly metrics: Option.Option<boolean>
  readonly capabilityFilter: Option.Option<boolean>
  readonly promptDirectory: Option.Option<string>
  /** Where the host listens. */
  readonly port: number
  readonly token: Redacted.Redacted
  readonly adminToken: Option.Option<Redacted.Redacted>
}

// Two hosts on one machine listen on ports of their own, and do not share what
// they know: `gpu-0` can be another server to each.
const stateDirectory = (port: number) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const dirs = yield* UserDirectories.UserDirectories
      const path = yield* Path.Path
      return KeyValueStore.layerFileSystem(path.join(yield* dirs.state("effect-comfy"), "prompt-directory", `${port}`))
    })
  ).pipe(Layer.provide(UserDirectories.layer))

/** Keeps which backend has which prompt where `--prompt-directory` says: by default on disk, if it can. */
const promptDirectoryLayer = (
  where: string | undefined,
  port: number
): Layer.Layer<PromptDirectory.PromptDirectory, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> => {
  if (where === "memory") {
    return PromptDirectory.layerMemory()
  }
  const onDisk = PromptDirectory.layerKeyValueStore().pipe(
    Layer.provide(where === undefined || where === "auto" ? stateDirectory(port) : KeyValueStore.layerFileSystem(where))
  )
  return where === undefined
    ? Layer.catchTag(onDisk, "PlatformError", (error) =>
        Layer.unwrap(
          Effect.as(
            Effect.logWarning(
              "Which backend has which prompt is kept in memory, so a restart forgets it (--prompt-directory)",
              error
            ),
            PromptDirectory.layerMemory()
          )
        )
      )
    : onDisk
}

const routerLayerOf = (strategy: RoutingStrategy): Layer.Layer<ComfyRouter.ComfyRouter> =>
  Match.value(strategy).pipe(
    Match.when("least-loaded", () => ComfyRouter.layerLeastLoaded()),
    Match.when("p2c", () => ComfyRouter.layerLeastLoaded({ powerOfTwoChoices: true })),
    Match.when("round-robin", () => ComfyRouter.layerRoundRobin),
    Match.when("consistent-hash", () => ComfyRouter.layerConsistentHash()),
    Match.exhaustive
  )

const breakerLayerOf = (
  cliOverride: Option.Option<boolean>,
  fileSetting: HostFileConfig["circuitBreaker"]
): Option.Option<Layer.Layer<CircuitBreaker.CircuitBreaker>> => {
  const fileConfig = Predicate.isObject(fileSetting) ? fileSetting : undefined
  const fileEnabled = Predicate.isBoolean(fileSetting) ? fileSetting : (fileConfig?.enabled ?? true)
  const enabled = Option.getOrElse(cliOverride, () => fileEnabled)
  if (!enabled) {
    return Option.none()
  }
  return Option.some(
    ComfyBackends.layerCircuitBreaker({
      tripPolicy:
        fileConfig?.consecutiveFailures === undefined
          ? undefined
          : CircuitBreaker.consecutive(fileConfig.consecutiveFailures),
      openDuration: fileConfig?.openSeconds === undefined ? undefined : Duration.seconds(fileConfig.openSeconds)
    })
  )
}

/**
 * Resolves `--config`, `--backend`, `COMFY_BACKENDS`, and CLI overrides into a
 * ready-to-serve `MultiHost` router layer, or fails with `InvalidHostConfig`
 * (never printing backend URLs or tokens).
 */
export const buildMultiHostLayer = Effect.fnUntraced(function* (
  input: MultiServeOverrides
): Effect.fn.Return<
  Layer.Layer<
    never,
    PlatformError.PlatformError,
    HttpRouter.HttpRouter | HttpClient.HttpClient | Socket.WebSocketConstructor | FileSystem.FileSystem | Path.Path
  >,
  InvalidHostConfig
> {
  const file = Option.getOrUndefined(input.fileConfig)
  const merged = new Map<PoolSchema.BackendId, ComfyBackends.BackendSpec>()

  const fileEntries =
    file?.backends === undefined
      ? Array.empty<readonly [PoolSchema.BackendId, typeof BackendFileEntry.Type]>()
      : Record.toEntries(file.backends)
  for (const [id, entry] of fileEntries) {
    merged.set(id, {
      connection: { baseUrl: entry.url, user: entry.user },
      weight: entry.weight,
      tags: entry.tags,
      maxQueueDepth: entry.maxQueueDepth,
      eagerConnect: entry.eagerConnect
    })
  }

  const overrideEntries: ReadonlyArray<readonly [PoolSchema.BackendId, URL]> = Option.match(input.cliBackends, {
    onNone: () =>
      Array.isReadonlyArrayEmpty(fileEntries)
        ? Option.match(input.envBackends, {
            onNone: () => Array.empty<readonly [PoolSchema.BackendId, URL]>(),
            onSome: (record) => Record.toEntries(record)
          })
        : Array.empty<readonly [PoolSchema.BackendId, URL]>(),
    onSome: (record) => Record.toEntries(record)
  })

  for (const [id, url] of overrideEntries) {
    const existing = merged.get(id)
    merged.set(
      id,
      existing === undefined
        ? { connection: { baseUrl: url } }
        : { ...existing, connection: { ...existing.connection, baseUrl: url } }
    )
  }

  if (merged.size === 0) {
    return yield* new InvalidHostConfig({ message: "at least one backend must be configured" })
  }

  const backendRecord: Record<string, ComfyBackends.BackendSpec> = Record.fromEntries(merged.entries())
  const userdataBackend = Option.getOrElse(input.userdataBackend, () => file?.userdataBackend)
  if (userdataBackend !== undefined && userdataBackend !== "shared" && !merged.has(userdataBackend)) {
    return yield* new InvalidHostConfig({
      message: `userdata backend "${userdataBackend}" is not in the configured pool`
    })
  }

  const routing = Option.getOrElse(input.routing, () => file?.routing ?? ("least-loaded" as const))
  const storage = Option.getOrElse(input.storage, () => file?.storage ?? ("local" as const))
  const healthEndpoints = Option.getOrElse(input.healthEndpoints, () => file?.healthEndpoints ?? true)
  const backendRoutesEnabled = Option.getOrElse(input.backendRoutes, () => file?.backendRoutes ?? true)
  const clusterEnabled = Option.getOrElse(input.cluster, () => file?.cluster ?? true)
  const metricsEnabled = Option.getOrElse(input.metrics, () => file?.metrics ?? false)
  const capabilityFilterEnabled = Option.getOrElse(input.capabilityFilter, () => file?.capabilityFilter ?? false)
  // One backend has every prompt, so there is nothing to forget.
  const promptDirectory = Option.getOrElse(
    input.promptDirectory,
    () => file?.promptDirectory ?? (merged.size > 1 ? undefined : "memory")
  )
  const clusterOption: MultiHost.Options["cluster"] = {
    enabled: clusterEnabled,
    adminToken: Option.getOrUndefined(input.adminToken)
  }

  const poolOptions: ComfyBackends.PoolOptions = {
    healthCheckInterval:
      file?.healthCheckIntervalSeconds === undefined
        ? undefined
        : file.healthCheckIntervalSeconds === false
          ? false
          : Duration.seconds(file.healthCheckIntervalSeconds),
    healthCheckTimeout:
      file?.healthCheckTimeoutSeconds === undefined ? undefined : Duration.seconds(file.healthCheckTimeoutSeconds),
    unhealthyThreshold: file?.unhealthyThreshold,
    initialProbe: file?.initialProbe,
    probeCapabilities: capabilityFilterEnabled
  }

  const baseBackends = ComfyBackends.layer(backendRecord, poolOptions)
  const breaker = breakerLayerOf(input.circuitBreaker, file?.circuitBreaker)
  const backendsWithBreaker = Option.match(breaker, {
    onNone: () => baseBackends,
    onSome: (breakerLayer) => baseBackends.pipe(Layer.provideMerge(breakerLayer))
  })
  const backendsLayer = metricsEnabled
    ? backendsWithBreaker.pipe(Layer.provideMerge(HostObservability.layerMetrics))
    : backendsWithBreaker

  const coreHost = MultiHost.layer({
    token: input.token,
    storage,
    userdataBackend,
    backendRoutes: backendRoutesEnabled ? "/backends" : false,
    healthEndpoints,
    cluster: clusterOption,
    ...browserAccess(input, file)
  })

  const baseRouter = routerLayerOf(routing)
  const coreAndPrometheus = metricsEnabled ? Layer.merge(coreHost, HostObservability.layerPrometheus()) : coreHost
  // Stage router above backendsLayer so ComfyBackends is constructed once and
  // shared cleanly between MultiHost, layerPrometheus, and layerCapabilityFilter.
  const withRouter = capabilityFilterEnabled
    ? coreAndPrometheus.pipe(Layer.provide(ComfyRouter.layerCapabilityFilter({ base: baseRouter })))
    : coreAndPrometheus.pipe(Layer.provide(baseRouter))

  return withRouter.pipe(Layer.provide([backendsLayer, promptDirectoryLayer(promptDirectory, input.port)]))
})
