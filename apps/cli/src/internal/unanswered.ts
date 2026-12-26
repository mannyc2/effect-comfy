/**
 * What `comfy` says when nothing answers, beside the error: which address it
 * asked, and the variable that names it. The error itself names none, as a
 * host passes it on to its callers.
 */
import { Console, Effect, Option, Schema } from "effect"
import { ComfyError } from "effect-comfy"
import { hostUrl } from "./config.ts"
import { comfyTarget } from "./local.ts"

// Without the login or token an address can carry.
const shown = (url: URL): string => url.origin + url.pathname

const asked = Effect.gen(function* () {
  const host = yield* hostUrl
  return Option.isSome(host)
    ? { at: `the comfy serve host at ${shown(host.value)}`, isHost: true }
    : { at: `ComfyUI at ${shown((yield* comfyTarget).baseUrl)}`, isHost: false }
})

/** Says on stderr whom a command is waiting for. */
export const sayWaiting = Effect.flatMap(asked, ({ at }) => Console.error(`waiting for ${at}`)).pipe(Effect.ignore)

// The error has no reason to give: a host passes it on.
const why = "Add --log-level debug to see why."

const isRequestError = Schema.is(ComfyError.ComfyRequestError)
const isUnreachable = Schema.is(ComfyError.ComfyUnreachable)

/** Says on stderr, for a command that failed with `error`, where nothing answered, if that is why. */
export const sayUnanswered = (error: unknown) =>
  isRequestError(error) && isUnreachable(error.reason)
    ? asked.pipe(
        Effect.flatMap(({ at, isHost }) =>
          Console.error(
            isHost
              ? `No answer from ${at}, or from the ComfyUI behind it. COMFY_HOST_URL names the host. ${why}`
              : `No answer from ${at}. Start it there, or set COMFYUI_URL to the address it runs at. ${why}`
          )
        ),
        Effect.ignore
      )
    : Effect.void
