/**
 * `comfy serve`: a `ComfyHost` that other processes reach over a WebSocket.
 */
import { Array, Config, Console, Effect, Layer, Option, Schema, String } from "effect"
import { CliError, Command, Flag } from "effect/cli"
import { HttpRouter, HttpServer } from "effect/http"
import { type ComfyConnection, ComfyHost } from "effect-comfy"
import { hostToken } from "../internal/config.ts"
import type { Subcommand } from "../internal/subcommand.ts"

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

const ipv4Loopback = /^127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/
const isZeroHex = (group: string) => /^0{1,4}$/.test(group)
const isOneHex = (group: string) => /^0{0,3}1$/.test(group)

// Checks an IPv6 address or prefix of `total` 16-bit groups where every group
// before the last is zero and the last satisfies `isLast`.
const hasTrailingGroup = (text: string, total: number, isLast: (group: string) => boolean): boolean => {
  const halves = String.split(text, "::")
  if (halves.length === 1) {
    const groups = String.split(text, ":")
    return (
      groups.length === total &&
      Array.every(Array.dropRight(groups, 1), (group) => isZeroHex(group)) &&
      Option.exists(Array.last(groups), (last) => isLast(last))
    )
  }
  if (halves.length !== 2) {
    return false
  }
  const [left, right = ""] = halves
  const leftGroups = left === "" ? [] : String.split(left, ":")
  const rightGroups = right === "" ? [] : String.split(right, ":")
  return (
    Array.isReadonlyArrayNonEmpty(rightGroups) &&
    leftGroups.length + rightGroups.length < total &&
    Array.every(leftGroups, (group) => isZeroHex(group)) &&
    Array.every(Array.initNonEmpty(rightGroups), (group) => isZeroHex(group)) &&
    isLast(Array.lastNonEmpty(rightGroups))
  )
}

const isIpv6Loopback = (host: string): boolean => {
  const lastColon = String.lastIndexOf(":")(host)
  if (Option.isSome(lastColon) && ipv4Loopback.test(String.slice(lastColon.value + 1)(host))) {
    return hasTrailingGroup(String.slice(0, lastColon.value)(host), 6, (group) => group === "ffff")
  }
  return hasTrailingGroup(host, 8, (group) => isOneHex(group))
}

// Only another process on this machine can reach a loopback address.
const isLoopback = (host: string): boolean => {
  const lower = String.toLowerCase(host)
  return lower === "localhost" || lower === "localhost." || ipv4Loopback.test(lower) || isIpv6Loopback(lower)
}

// What `COMFY_HOST_PORT` takes too (`Config.Port`).
const Port = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }))

// `ws` treats `0` as unlimited, so refuse anything below 1.
const MaxPayload = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))

/**
 * The command, listening with the platform's HTTP server. It serves the
 * provided connection behind the token in `COMFY_HOST_TOKEN`, bounds each
 * WebSocket message to `maxPayload` bytes (default 32 MiB, overridden by
 * `--max-payload` or `COMFY_HOST_MAX_PAYLOAD`), and never prints the token.
 */
export const serve = <E>(
  server: (address: Address) => Layer.Layer<HttpServer.HttpServer, E>
): Subcommand<"serve", E | Config.ConfigError | MissingToken, ComfyConnection.ComfyConnection> =>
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
      )
    },
    Effect.fnUntraced(function* ({ port, listen, maxPayload }) {
      const token = yield* hostToken
      if (Option.isNone(token)) {
        return yield* new MissingToken()
      }
      if (!isLoopback(listen)) {
        yield* Console.error(exposed(listen))
      }
      const announce = Layer.effectDiscard(
        HttpServer.addressFormattedWith((address) =>
          Console.error(`comfy serve: RPC at ${String.replace(/^http/, "ws")(address)}/rpc`)
        )
      )
      return yield* Layer.launch(
        announce.pipe(
          Layer.provide(HttpRouter.serve(ComfyHost.layer({ token: token.value }), { disableListenLog: true })),
          Layer.provide(server({ port, host: listen, maxPayload }))
        )
      )
    })
  ).pipe(Command.withDescription("Serve every procedure over a WebSocket, behind a bearer token."))
