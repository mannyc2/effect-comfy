/**
 * Shared timing-safe bearer token verification for `RpcGuards.layerBearerToken`
 * and the hosts' HTTP routes (which also accept an `HttpOnly` session cookie so
 * browser `<img>` tags can authenticate without putting tokens in URLs).
 */
import { Array, Cause, Context, Effect, Layer, Option, Record, Redacted, String } from "effect"
import { Digest, Mac, SecureRandom } from "effect/crypto"
import { Base64Url } from "effect/encoding"
import { Cookies, Headers } from "effect/http"
import type { Rpc } from "effect/rpc"
import { Access } from "./access.ts"

const utf8 = new TextEncoder()

// ASCII control characters (0x00-0x1f and 0x7f) are invalid in HTTP headers.
const hasControlChar = (text: string): boolean =>
  Array.some(String.split(text, ""), (char) =>
    Option.exists(String.charCodeAt(char, 0), (code) => code < 0x20 || code === 0x7f)
  )

// What the session cookie signs. The cookie holds HMAC-SHA256(token, sessionLabel), never the
// token: cookies are not isolated by port, and one without `Secure` travels over plain http, so a
// cookie can leak where a header would not. What leaks then opens only the routes that read the
// cookie, and does not reveal a token that may be in use elsewhere.
const sessionLabel = utf8.encode("effect-comfy/host/session")

/** What a host says of a call that carries no admin token, or a wrong one. */
export const adminTokenRefused = "missing or wrong admin bearer token"

/** Whether a request's headers carry a credential. */
export type HeaderCheck = (headers: Headers.Headers) => Effect.Effect<boolean>

/** Passes what either check does. A host without an admin token has no `second`. */
export const eitherCheck = (first: HeaderCheck, second: HeaderCheck | undefined): HeaderCheck =>
  second === undefined
    ? first
    : (headers) => Effect.flatMap(first(headers), (ok) => (ok ? Effect.succeed(true) : second(headers)))

/**
 * RPC middleware that runs a call whose headers carry a token that may make it,
 * and fails any other with `refused` of why. The admin token makes every call,
 * and it alone those whose `Access` is not "user". A host without one has no
 * `checkAdmin`, and its token makes every call.
 */
export const tokenGuard = <Refused>(
  checkUser: HeaderCheck,
  checkAdmin: HeaderCheck | undefined,
  refused: (message: string) => Refused
) => {
  const checkAny = eitherCheck(checkUser, checkAdmin)
  return <A, E, R>(
    call: Effect.Effect<A, E, R>,
    { headers, rpc }: { readonly headers: Headers.Headers; readonly rpc: Rpc.AnyWithProps }
  ): Effect.Effect<A, E | Refused, R> => {
    const [check, message] =
      checkAdmin !== undefined && Context.get(rpc.annotations, Access) !== "user"
        ? [checkAdmin, adminTokenRefused]
        : [checkAny, "missing or wrong bearer token"]
    return Effect.flatMap(check(headers), (ok): Effect.Effect<A, E | Refused, R> =>
      ok ? call : Effect.fail(refused(message))
    )
  }
}

/** Validates `token` and builds timing-safe checks of a bearer header or of the token itself. */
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

  return { sha256, expectedRaw, checkRaw, checkBearer }
})

/**
 * `makeVerifier` plus the session cookie: the value `POST sessionPath` sets
 * for `token`, and checks of a request's cookie against it.
 */
export const makeSessionVerifier = Effect.fnUntraced(function* (token: Redacted.Redacted) {
  const { sha256, expectedRaw, checkRaw, checkBearer } = yield* makeVerifier(token)
  const mac = yield* Mac.Mac
  const key = yield* Effect.orDie(Mac.key(Mac.hmacSha256, utf8.encode(Redacted.value(token))))
  const sessionValue = Base64Url.encode(yield* Effect.orDie(mac.sign(key, sessionLabel)))
  const expectedSession = yield* sha256(sessionValue)

  // Whether the cookie holds the session value, or, with `orToken`, the token itself.
  const checkCookie = (headers: Headers.Headers, cookieName: string, orToken: boolean): Effect.Effect<boolean> =>
    Option.match(
      Option.flatMap(Headers.get(headers, "cookie"), (header) => Record.get(Cookies.parseHeader(header), cookieName)),
      {
        onNone: () => Effect.succeed(false),
        onSome: (cookie) =>
          Effect.map(sha256(cookie), (given) => {
            const isSession = Mac.timingSafeEqual(given, expectedSession)
            const isToken = Mac.timingSafeEqual(given, expectedRaw)
            return isSession || (orToken && isToken)
          })
      }
    )

  const orCookie =
    (orToken: boolean) =>
    (headers: Headers.Headers, cookieName: string): Effect.Effect<boolean> =>
      Effect.flatMap(checkBearer(headers), (ok) =>
        ok ? Effect.succeed(true) : checkCookie(headers, cookieName, orToken)
      )

  return {
    checkRaw,
    checkBearer,
    /** The bearer token, or the session cookie. */
    checkBearerOrSession: orCookie(false),
    /**
     * The bearer token, the session cookie, or a cookie that holds the token:
     * in 0.0.2 `/images` and `/previews` took such a cookie, which the app set.
     */
    checkMedia: orCookie(true),
    sessionValue
  }
})

/** The crypto services `makeSessionVerifier` needs, on Web Crypto. */
export const layerCrypto: Layer.Layer<Digest.Digest | Mac.Mac> = Layer.merge(
  Digest.layerWebCrypto,
  Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))
)
