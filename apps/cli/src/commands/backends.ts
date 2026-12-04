/**
 * `comfy backends`: cluster observability and admin control-plane subcommands
 * derived from `ClusterRpcs.HostClusterRpcs` and
 * `ClusterRpcs.HostClusterAdminRpcs` via `RpcCli`.
 */
import { type Config, Effect, Layer, Option, Redacted, Schema } from "effect"
import { CliError, Command } from "effect/cli"
import { RpcClient, type RpcGroup, RpcSerialization } from "effect/rpc"
import { Socket } from "effect/socket"
import { RpcCli } from "effect-comfy/cli"
import { ClusterRpcs } from "effect-comfy/host"
import { adminToken, hostToken, hostUrl } from "../internal/config.ts"
import type { Subcommand } from "../internal/subcommand.ts"

/** Message shown when `comfy backends` is called without `COMFY_HOST_URL`. */
export const missingHostUrl =
  "comfy backends: set COMFY_HOST_URL to the ws:// or wss:// URL of a multi-backend comfy serve host"

/** `comfy backends` was called without `COMFY_HOST_URL`; it shows `missingHostUrl`. */
export class MissingHostUrl extends Schema.TaggedError<MissingHostUrl, { readonly brand: unique symbol }>()(
  "MissingHostUrl",
  {}
) {
  override get [CliError.userMessage](): string {
    return missingHostUrl
  }
}

type ReadTag = RpcGroup.Rpcs<typeof ClusterRpcs.HostClusterRpcs>["_tag"]
type AdminTag = RpcGroup.Rpcs<typeof ClusterRpcs.HostClusterAdminRpcs>["_tag"]

const readCommands = [
  "ListBackends",
  "WatchBackends",
  "GetClusterQueue",
  "ClusterQueueStatus",
  "GetClusterHistory",
  "LocatePrompt",
  "GetClusterSystemStats",
  "ClusterEvents"
] as const satisfies ReadonlyArray<ReadTag>

const adminCommands = ["DrainBackend", "UndrainBackend", "ResetCircuit"] as const satisfies ReadonlyArray<AdminTag>

// Reads only the token env var needed first so an unrelated invalid
// COMFY_HOST_ADMIN_TOKEN does not break read-only commands (and an operator
// setting only COMFY_HOST_ADMIN_TOKEN can run both read and admin commands).
const resolveToken = (preferAdmin: boolean) =>
  Effect.gen(function* () {
    const primary = yield* preferAdmin ? adminToken : hostToken
    return Option.isSome(primary) ? primary : yield* preferAdmin ? hostToken : adminToken
  })

const buildProtocol = (preferAdmin: boolean) =>
  Effect.gen(function* () {
    const host = yield* hostUrl
    if (Option.isNone(host)) {
      return yield* new MissingHostUrl()
    }
    const chosen = yield* resolveToken(preferAdmin)
    return yield* Layer.build(
      RpcClient.layerProtocolSocket().pipe(
        Layer.provide([
          Socket.layerWebSocket(host.value.href, {
            headers: Option.isSome(chosen) ? { authorization: `Bearer ${Redacted.value(chosen.value)}` } : undefined
          }),
          RpcSerialization.layerJson
        ])
      )
    )
  })

const readClient = Effect.flatMap(buildProtocol(false), (protocol) =>
  RpcClient.make(ClusterRpcs.HostClusterRpcs, { flatten: true }).pipe(Effect.provide(protocol))
)

const adminClient = Effect.flatMap(buildProtocol(true), (protocol) =>
  RpcClient.make(ClusterRpcs.HostClusterAdminRpcs, { flatten: true }).pipe(Effect.provide(protocol))
)

/**
 * The `comfy backends` subcommand group: read-only telemetry subcommands send
 * `COMFY_HOST_TOKEN` (falling back to `COMFY_HOST_ADMIN_TOKEN`); admin
 * mutations (`drain-backend`, `undrain-backend`, `reset-circuit`, requiring
 * `--yes`) send `COMFY_HOST_ADMIN_TOKEN` (falling back to `COMFY_HOST_TOKEN`).
 */
export const backends: Subcommand<
  "backends",
  | CliError.CliError
  | Config.ConfigError
  | MissingHostUrl
  | Schema.SchemaError
  | RpcCli.DefinitionError
  | RpcCli.InvalidInput
  | RpcCli.ConfirmationRequired
  | RpcCli.ProcedureFailed,
  Socket.WebSocketConstructor
> = Command.make("backends").pipe(
  Command.withDescription("Inspect and manage backends on a multi-backend comfy serve host."),
  Command.withSubcommands([
    ...RpcCli.subcommands(ClusterRpcs.HostClusterRpcs, { client: readClient, expose: readCommands }),
    ...RpcCli.subcommands(ClusterRpcs.HostClusterAdminRpcs, { client: adminClient, expose: adminCommands })
  ])
)
