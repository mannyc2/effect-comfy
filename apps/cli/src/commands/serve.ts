/**
 * `comfy serve`: a `ComfyHost` that other processes reach over a WebSocket.
 */
import { Config, Console, Effect, Layer, String } from "effect"
import { Command, Flag } from "effect/cli"
import { HttpRouter, HttpServer } from "effect/http"
import { type ComfyConnection, ComfyHost } from "effect-comfy"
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

/**
 * The command, listening with the platform's HTTP server. It serves the
 * provided connection behind the token in `COMFY_HOST_TOKEN`, and never
 * prints the token.
 */
export const serve = <E>(
  server: (address: Address) => Layer.Layer<HttpServer.HttpServer, E>
): Subcommand<"serve", E | Config.ConfigError, ComfyConnection.ComfyConnection> =>
  Command.make(
    "serve",
    {
      port: Flag.Int("port").pipe(
        Flag.withDescription("The port to listen on"),
        Flag.withFallbackConfig(Config.Port("COMFY_HOST_PORT")),
        Flag.withDefault(8189)
      ),
      listen: Flag.String("listen").pipe(
        Flag.withDescription("The address to listen on; 0.0.0.0 lets other machines connect"),
        Flag.withDefault("127.0.0.1")
      )
    },
    Effect.fnUntraced(function* ({ port, listen }) {
      const token = yield* Config.Redacted("COMFY_HOST_TOKEN").pipe(Effect.tapError(() => Console.error(missingToken)))
      const announce = Layer.effectDiscard(
        HttpServer.addressFormattedWith((address) =>
          Console.error(`comfy serve: RPC at ${String.replace(/^http/, "ws")(address)}/rpc`)
        )
      )
      return yield* Layer.launch(
        announce.pipe(
          Layer.provide(HttpRouter.serve(ComfyHost.layer({ token }), { disableListenLog: true })),
          Layer.provide(server({ port, host: listen }))
        )
      )
    })
  ).pipe(Command.withDescription("Serve every procedure over a WebSocket, behind a bearer token."))
