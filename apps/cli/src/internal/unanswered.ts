/**
 * What `comfy` says when nothing answers, or the host refuses the token, beside
 * the error: which address it asked, and the variable that names it. The error
 * itself names none, as a host passes it on to its callers.
 */
import { Console, Effect, Option, Predicate, Schema } from "effect"
import { HttpClientError } from "effect/http"
import { RpcClientError } from "effect/rpc"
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
const isClientError = Schema.is(RpcClientError.RpcClientError)

// What a command that asks the host itself, and no ComfyUI, fails with has a
// status when the host answered with nothing else.
const sayOfHost = ({ reason }: RpcClientError.RpcClientError) =>
  Effect.flatMap(asked, ({ at }) => {
    const cause = Predicate.hasProperty(reason, "cause") ? reason.cause : undefined
    if (cause instanceof HttpClientError.StatusCodeError) {
      return cause.response.status === 401
        ? Console.error(
            `The token was refused by ${at}. COMFY_HOST_TOKEN holds the token, and COMFY_HOST_ADMIN_TOKEN the admin's.`
          )
        : Effect.void
    }
    return Predicate.isTagged(reason, "RpcClientDefect")
      ? Effect.void
      : Console.error(`No answer from ${at}. COMFY_HOST_URL names the host. ${why}`)
  })

const sayOfComfyUI = Effect.flatMap(asked, ({ at, isHost }) =>
  Console.error(
    isHost
      ? `No answer from ${at}, or from the ComfyUI behind it. COMFY_HOST_URL names the host. ${why}`
      : `No answer from ${at}. Start it there, or set COMFYUI_URL to the address it runs at. ${why}`
  )
)

/**
 * Says on stderr, for a command that failed with `error`, where nothing
 * answered or who refused the token of `comfy backends`, if that is why.
 */
export const sayUnanswered = (error: unknown) =>
  isRequestError(error) && isUnreachable(error.reason)
    ? Effect.ignore(sayOfComfyUI)
    : isClientError(error)
      ? Effect.ignore(sayOfHost(error))
      : Effect.void
