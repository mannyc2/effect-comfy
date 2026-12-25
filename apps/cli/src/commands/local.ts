/**
 * `comfy up` and `comfy down`: starts the ComfyUI that `COMFY_LOCAL` tells of,
 * and stops it. The other commands start it themselves when they need it.
 */
import { type Config, Console, Effect, Schema } from "effect"
import { CliError, Command } from "effect/cli"
import type { HttpClient } from "effect/http"
import { LocalComfy, type LocalError } from "effect-comfy/local"
import { type InvalidLocalFile, localComfy } from "../internal/local.ts"
import type { Subcommand } from "../internal/subcommand.ts"

/** `comfy up` or `comfy down` was called without `COMFY_LOCAL`. */
export class MissingLocalFile extends Schema.TaggedError<MissingLocalFile, { readonly brand: unique symbol }>()(
  "MissingLocalFile",
  {}
) {
  override get [CliError.userMessage](): string {
    return `Set COMFY_LOCAL to a file that says where ComfyUI is on this computer, such as {"folder": {"path": "/home/me/ComfyUI"}} or {"docker": {"image": "comfyui", "options": ["--gpus", "all"]}}`
  }
}

/** Every way the two can fail. */
export type Failure =
  | Config.ConfigError
  | InvalidLocalFile
  | MissingLocalFile
  | LocalError.ComfyNotStarted
  | LocalError.LauncherFailed

const required = Effect.flatMap(localComfy, (local) => Effect.fromOption(local)).pipe(
  Effect.catchTag("NoSuchElementError", () => Effect.fail(new MissingLocalFile()))
)

export const up: Subcommand<"up", Failure, Command.Environment | HttpClient.HttpClient> = Command.make(
  "up",
  {},
  Effect.fnUntraced(function* () {
    const local = yield* required
    const started = yield* LocalComfy.start(local)
    yield* Console.log(`ComfyUI ${started ? "is ready" : "already runs"} at ${local.baseUrl.origin}`)
  })
).pipe(
  Command.withDescription(
    "Start the ComfyUI that COMFY_LOCAL tells of, and wait until it is ready. Other commands start it themselves."
  )
)

export const down: Subcommand<"down", Failure, Command.Environment> = Command.make(
  "down",
  {},
  Effect.fnUntraced(function* () {
    const local = yield* required
    const stopped = yield* LocalComfy.stop(local)
    yield* Console.log(
      stopped ? "ComfyUI is stopped" : `No ComfyUI that comfy or a program started runs at ${local.baseUrl.origin}`
    )
  })
).pipe(Command.withDescription("Stop the ComfyUI that COMFY_LOCAL tells of, whoever uses it."))
