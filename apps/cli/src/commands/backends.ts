/**
 * `comfy backends`: cluster observability and admin control-plane subcommands
 * derived from `ClusterRpcs.HostClusterRpcs` and
 * `ClusterRpcs.HostClusterAdminRpcs` via `RpcCli`.
 */
import { type Config, Context, Effect, Layer, Option, type Schema } from "effect"
import { type CliError, Command } from "effect/cli"
import type { RpcGroup } from "effect/rpc"
import type { Socket } from "effect/socket"
import { RpcCli } from "effect-comfy/cli"
import { ClusterClient, ClusterRpcs } from "effect-comfy/host"
import { clientToken, type MissingHostUrl, requiredHostUrl } from "../internal/config.ts"
import type { Subcommand } from "../internal/subcommand.ts"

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
    const host = yield* requiredHostUrl("comfy backends")
    const chosen = yield* clientToken({ preferAdmin })
    const context = yield* Layer.build(
      ClusterClient.layerControlRemote({ url: host.href, token: Option.getOrUndefined(chosen) })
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
