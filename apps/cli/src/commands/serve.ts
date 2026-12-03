/**
 * `comfy serve`: a `ComfyHost` that other processes reach over a WebSocket.
 */
import { Config, Console, Effect, Layer, Option, Schema, String } from "effect"
import { CliError, Command, Flag } from "effect/cli"
import { HttpRouter, HttpServer } from "effect/http"
import { type ComfyConnection, ComfyHost } from "effect-comfy"
import { hostToken } from "../internal/config.ts"
import type { Subcommand } from "../internal/subcommand.ts"

/** Where `comfy serve` listens. */
export interface Address {
  readonly port: number
  readonly host: string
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

// Only another process on this machine can reach a loopback address.
const isLoopback = (host: string): boolean => host === "localhost" || host === "::1" || String.startsWith("127.")(host)

// What `COMFY_HOST_PORT` takes too (`Config.Port`).
const Port = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }))

/**
 * The command, listening with the platform's HTTP server. It serves the
 * provided connection behind the token in `COMFY_HOST_TOKEN`, and never
 * prints the token.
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
      )
    },
    Effect.fnUntraced(function* ({ port, listen }) {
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
          Layer.provide(server({ port, host: listen }))
        )
      )
    })
  ).pipe(Command.withDescription("Serve every procedure over a WebSocket, behind a bearer token."))
