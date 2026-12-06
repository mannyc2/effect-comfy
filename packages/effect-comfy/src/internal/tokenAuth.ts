/**
 * Shared timing-safe bearer token verification for `RpcGuards.layerBearerToken`
 * and `ComfyHost`'s HTTP routes (which also accept an `HttpOnly` cookie so
 * browser `<img>` tags can authenticate without putting tokens in URLs).
 */
import { Array, Cause, Effect, Option, Record, Redacted, String } from "effect"
import { Digest, Mac } from "effect/crypto"
import { Cookies, Headers } from "effect/http"

const utf8 = new TextEncoder()

// ASCII control characters (0x00-0x1f and 0x7f) are invalid in HTTP headers.
const hasControlChar = (text: string): boolean =>
  Array.some(String.split(text, ""), (char) =>
    Option.exists(String.charCodeAt(char, 0), (code) => code < 0x20 || code === 0x7f)
  )

/** Validates `token` and builds timing-safe header and cookie verifiers. */
export const makeVerifier = Effect.fnUntraced(function* (token: Redacted.Redacted) {
  const raw = Redacted.value(token)
  if (String.isEmpty(String.trim(raw))) {
    return yield* Effect.die(new Cause.IllegalArgumentError("The bearer token is empty, so any caller could send it"))
  }
  if (String.trim(raw) !== raw) {
    return yield* Effect.die(
      new Cause.IllegalArgumentError(
        "The bearer token has leading or trailing whitespace, which HTTP strips from the header"
      )
    )
  }
  if (hasControlChar(raw)) {
    return yield* Effect.die(
      new Cause.IllegalArgumentError(
        "The bearer token contains an ASCII control character, which an HTTP header cannot carry"
      )
    )
  }
  const { digest } = yield* Digest.Digest
  const sha256 = (text: string) => digest(Digest.sha256, utf8.encode(text))
  const expectedBearer = yield* sha256(`Bearer ${raw}`)
  const expectedRaw = yield* sha256(raw)

  const checkRaw = (candidate: string): Effect.Effect<boolean> =>
    Effect.map(sha256(candidate), (given) => Mac.timingSafeEqual(given, expectedRaw))

  const checkBearer = (headers: Headers.Headers): Effect.Effect<boolean> =>
    Effect.map(sha256(Option.getOrElse(Headers.get(headers, "authorization"), () => "")), (given) =>
      Mac.timingSafeEqual(given, expectedBearer)
    )

  const checkBearerOrCookie = (headers: Headers.Headers, cookieName: string): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      if (yield* checkBearer(headers)) {
        return true
      }
      const cookie = Option.flatMap(Headers.get(headers, "cookie"), (header) =>
        Record.get(Cookies.parseHeader(header), cookieName)
      )
      return Option.isSome(cookie) && (yield* checkRaw(cookie.value))
    })

  return { checkRaw, checkBearer, checkBearerOrCookie }
})
