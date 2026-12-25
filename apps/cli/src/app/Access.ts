/**
 * Who may use `comfy app`: a link that logs in one browser, a cookie that keeps
 * it logged in, and what every request is checked for.
 *
 * Listening on loopback alone keeps out neither the computer's other users nor
 * the web pages in the browser, and ComfyUI runs whatever it is sent.
 */
import {
  Array,
  ByteSize,
  Clock,
  Console,
  Context,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Number,
  Option,
  Path,
  Record,
  Ref,
  Result,
  Schema,
  String
} from "effect"
import { Digest, Mac, SecureRandom } from "effect/crypto"
import { Base64Url } from "effect/encoding"
import { Headers, HttpIncomingMessage, type HttpServerRequest, HttpServerResponse, HttpStatus } from "effect/http"
import { StoreFailed } from "./contract/AppRpcs.ts"
import { sessionPath } from "./contract/paths.ts"

/** The page's own files. They hold no data, so they load without a login. */
export const pagePaths = ["/", "/app.js", "/app.css"] as const

export class Access extends Context.Service<
  Access,
  {
    /** Prints a link that logs in one browser, unless the last one printed still does. */
    readonly printLink: Effect.Effect<void>
    /**
     * The answer to `POST /session`: a cookie for the code of the link, or a
     * new one for a cookie that is still good. Anything else is answered 401,
     * and prints a link, so that a second browser needs no restart.
     */
    readonly login: (
      request: HttpServerRequest.HttpServerRequest
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>
    /** The answer to a request that goes no further. */
    readonly refusal: (
      request: HttpServerRequest.HttpServerRequest
    ) => Effect.Effect<Option.Option<HttpServerResponse.HttpServerResponse>>
  }
>()("comfy/app/Access") {}

interface Link {
  readonly digest: Uint8Array
  readonly expires: number
}

const utf8 = new TextEncoder()
const linkLasts = Duration.minutes(10)
const loginLasts = Duration.days(30)

const keyFile = "app.key"
const keyBytes = 32
// 128 bits, which nobody guesses, so wrong codes need no limit.
const codeBytes = 16

// When it ends, in milliseconds, and an HMAC-SHA256 of that and the cookie's name.
const cookiePattern = /^(\d{1,16})\.([\w-]{43})$/

const readLogin = HttpIncomingMessage.schemaBodyJson(Schema.Struct({ code: Schema.String }))

const refuse = (status: "Unauthorized" | "Forbidden", why: string): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.text(why, { status: HttpStatus.fromLiteral(status) })

// The key that signs the cookies. It is kept, so that a restart logs nobody out.
const readKey = Effect.fnUntraced(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const random = yield* SecureRandom.SecureRandom
  const file = path.join(directory, keyFile)
  const kept = yield* Effect.asSome(fs.readFile(file)).pipe(
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone)
  )
  if (Option.isSome(kept) && kept.value.length === keyBytes) {
    return kept.value
  }
  const made = yield* random.randomBytes(keyBytes)
  const unfinished = `${file}.${Base64Url.encode(yield* random.randomBytes(8))}.tmp`
  yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 })
  yield* fs.writeFile(unfinished, made, { mode: 0o600 })
  yield* fs.rename(unfinished, file)
  return made
})

const make = Effect.fnUntraced(function* (options: { readonly port: number; readonly directory: string }) {
  const { digest } = yield* Digest.Digest
  const mac = yield* Mac.Mac
  const random = yield* SecureRandom.SecureRandom
  const bytes = yield* Effect.mapError(
    readKey(options.directory),
    (error) => new StoreFailed({ reason: `the key of the login cannot be kept: ${error.message}` })
  )
  const key = yield* Effect.orDie(Mac.key(Mac.hmacSha256, bytes))
  const link = yield* Ref.make(Option.none<Link>())

  // Browsers leave out the port that http has by default.
  const port = options.port === 80 ? "" : `:${options.port}`
  const hosts = Array.map(["localhost", "127.0.0.1", "[::1]"], (name) => `${name}${port}`)
  const address = `http://localhost${port}`
  // Cookies are shared by all ports of a host, so the name has the port.
  const cookieName = `comfy_app_${options.port}`

  const sha256 = (text: string) => digest(Digest.sha256, utf8.encode(text))
  const signed = (expires: string) => utf8.encode(`effect-comfy/app/session/${cookieName}/${expires}`)

  const printLink = Effect.gen(function* () {
    const code = Base64Url.encode(yield* random.randomBytes(codeBytes))
    const codeDigest = yield* sha256(code)
    const now = yield* Clock.currentTimeMillis
    const made = Option.some({ digest: codeDigest, expires: now + Duration.toMillis(linkLasts) })
    const isNew = yield* Ref.modify(link, (last): readonly [boolean, Option.Option<Link>] =>
      Option.exists(last, ({ expires }) => now < expires) ? [false, last] : [true, made]
    )
    if (isNew) {
      yield* Console.error(
        `comfy app: open ${address}/#code=${code} within ${Duration.toMinutes(linkLasts)} minutes. The link works once: for another browser, open ${address} there, and a new link appears here.`
      )
    }
  })

  // Whether `code` is that of the link, which then works no more.
  const redeem = Effect.fnUntraced(function* (code: string) {
    const given = yield* sha256(code)
    const now = yield* Clock.currentTimeMillis
    return yield* Ref.modify(link, (last): readonly [boolean, Option.Option<Link>] =>
      Option.exists(last, (made) => now < made.expires && Mac.timingSafeEqual(made.digest, given))
        ? [true, Option.none()]
        : [false, last]
    )
  })

  const isLoggedIn = Effect.fnUntraced(function* (request: HttpServerRequest.HttpServerRequest) {
    const cookie = Option.flatMap(Record.get(request.cookies, cookieName), (value) =>
      String.match(value, cookiePattern)
    )
    if (Option.isNone(cookie)) {
      return false
    }
    const [, expires = "", signature = ""] = cookie.value
    const tag = Base64Url.decode(signature)
    if (Result.isFailure(tag) || !(yield* Effect.orDie(mac.verify(key, tag.success, signed(expires))))) {
      return false
    }
    const now = yield* Clock.currentTimeMillis
    return Option.exists(Number.parse(expires), (end) => now < end)
  })

  const login = Effect.fnUntraced(function* (request: HttpServerRequest.HttpServerRequest) {
    const code = yield* readLogin(request).pipe(
      Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.kibibytes(1)),
      Effect.match({ onFailure: () => "", onSuccess: (body) => body.code })
    )
    if (!(yield* redeem(code)) && !(yield* isLoggedIn(request))) {
      yield* printLink
      return refuse("Unauthorized", "Open the newest link that comfy app printed in its terminal. A link works once.")
    }
    const expires = `${(yield* Clock.currentTimeMillis) + Duration.toMillis(loginLasts)}`
    const signature = Base64Url.encode(yield* Effect.orDie(mac.sign(key, signed(expires))))
    return yield* Effect.orDie(
      HttpServerResponse.setCookie(HttpServerResponse.empty(), cookieName, `${expires}.${signature}`, {
        httpOnly: true,
        sameSite: "strict",
        path: "/",
        maxAge: loginLasts
      })
    )
  })

  const refusal = Effect.fnUntraced(function* (request: HttpServerRequest.HttpServerRequest) {
    // A web site can point its own name at 127.0.0.1, and is then of the same
    // origin as this server. The browser still sends that name.
    const host = String.toLowerCase(Option.getOrElse(Headers.get(request.headers, "host"), () => ""))
    if (!Array.contains(hosts, host)) {
      return Option.some(refuse("Forbidden", `comfy app answers at ${address} only. Forward this same port to reach it.`))
    }
    // `SameSite` lets the pages on other ports of this computer through. Which
    // requests must name their origin is told by what they are and not by their
    // path, which can be written in many ways. A WebSocket is a GET.
    const mustName =
      (request.method !== "GET" && request.method !== "HEAD") || Headers.has(request.headers, "upgrade")
    const isForeign = Option.match(Headers.get(request.headers, "origin"), {
      onNone: () => mustName,
      onSome: (origin) => origin !== `http://${host}`
    })
    if (isForeign) {
      return Option.some(refuse("Forbidden", "comfy app takes requests from its own page only."))
    }
    const path = Array.headNonEmpty(String.split(request.url, "?"))
    const isOpen = path === sessionPath || Array.some(pagePaths, (open) => open === path)
    return isOpen || (yield* isLoggedIn(request))
      ? Option.none()
      : Option.some(refuse("Unauthorized", "Open the link that comfy app printed in its terminal."))
  })

  return Access.of({ printLink, login, refusal })
})

const layerCrypto = Layer.mergeAll(Digest.layerWebCrypto, Mac.layerWebCrypto).pipe(
  Layer.provideMerge(SecureRandom.layerWebCrypto)
)

/** For the app that listens on `port`. The key is kept in `directory`, readable by its owner alone. */
export const layer = (options: {
  readonly port: number
  readonly directory: string
}): Layer.Layer<Access, StoreFailed, FileSystem.FileSystem | Path.Path> =>
  Layer.effect(Access, make(options)).pipe(Layer.provide(layerCrypto))
