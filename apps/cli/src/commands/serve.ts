/**
 * `comfy serve`: a `ComfyHost` that other processes reach over a WebSocket.
 */
import { Config, Console, Effect, Layer, Option, Redacted, String } from "effect"
import { Command, Flag } from "effect/cli"
import { SecureRandom } from "effect/crypto"
import { Base64Url } from "effect/encoding"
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
 * The command, listening with the platform's HTTP server. It serves the
 * provided connection, and makes up a token when none is configured.
 */
export const serve = <E>(
  server: (address: Address) => Layer.Layer<HttpServer.HttpServer, E>
): Subcommand<"serve", E | Config.ConfigError, ComfyConnection.ComfyConnection | SecureRandom.SecureRandom> =>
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
      const configured = yield* hostToken
      const random = yield* SecureRandom.SecureRandom
      const token = Option.isSome(configured)
        ? configured.value
        : Redacted.make(Base64Url.encode(yield* random.randomBytes(32)))
      const announce = Layer.effectDiscard(
        HttpServer.addressFormattedWith((address) => {
          const url = `${String.replace(/^http/, "ws")(address)}/rpc`
          return Console.error(
            Option.isSome(configured)
              ? `comfy serve: RPC at ${url}`
              : `comfy serve: RPC at ${url}, token ${Redacted.value(token)} (set COMFY_HOST_TOKEN to choose one)`
          )
        })
      )
      return yield* Layer.launch(
        announce.pipe(
          Layer.provide(HttpRouter.serve(ComfyHost.layer({ token }), { disableListenLog: true })),
          Layer.provide(server({ port, host: listen }))
        )
      )
    })
  ).pipe(Command.withDescription("Serve every procedure over a WebSocket, behind a bearer token."))
