/**
 * `comfy backends`: cluster observability and admin control-plane subcommands
 * derived from `ClusterRpcs.HostClusterRpcs` and
 * `ClusterRpcs.HostClusterAdminRpcs` via `RpcCli`.
 */
import { type Config, Context, Effect, Layer, Option, Schema } from "effect"
import { CliError, Command } from "effect/cli"
import type { RpcGroup } from "effect/rpc"
import type { Socket } from "effect/socket"
import { RpcCli } from "effect-comfy/cli"
import { ClusterClient, ClusterRpcs } from "effect-comfy/host"
import { clientToken, hostUrl } from "../internal/config.ts"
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

const buildControl = (preferAdmin: boolean) =>
  Effect.gen(function* () {
    const host = yield* hostUrl
    if (Option.isNone(host)) {
      return yield* new MissingHostUrl()
    }
    const chosen = yield* clientToken({ preferAdmin })
    const context = yield* Layer.build(
      ClusterClient.layerControlRemote({ url: host.value.href, token: Option.getOrUndefined(chosen) })
    )
    return Context.get(context, ClusterClient.ClusterControl)
  })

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
  | RpcCli.InvalidInput
  | RpcCli.ConfirmationRequired
  | RpcCli.ProcedureFailed,
  Socket.WebSocketConstructor
> = Command.make("backends").pipe(
  Command.withDescription("Inspect and manage backends on a multi-backend comfy serve host."),
  Command.withSubcommands([
    ...RpcCli.subcommands(ClusterRpcs.HostAllClusterRpcs, { client: buildControl(false), expose: readCommands }),
    ...RpcCli.subcommands(ClusterRpcs.HostAllClusterRpcs, { client: buildControl(true), expose: adminCommands })
  ])
)
