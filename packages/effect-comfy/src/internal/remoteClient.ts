/**
 * Shared transport and error-mapping helpers for the clients of a host
 * (`ComfyClient.layerRemote`, `ComfyPool.layerRemote`, `ClusterControl.layerRemote`).
 */
import {
  Duration,
  Effect,
  Layer,
  Match,
  MutableRef,
  Option,
  Predicate,
  Record,
  Redacted,
  Result,
  Schema,
  Stream,
  String,
  SynchronizedRef
} from "effect"
import {
  FetchHttpClient,
  Headers,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  type HttpClientResponse,
  Url
} from "effect/http"
import { type Rpc, RpcClient, RpcClientError, type RpcSchema, RpcSerialization } from "effect/rpc"
import { Socket } from "effect/socket"
import type { ComfyRequestError } from "../ComfyError.ts"
import { RateLimited, Unauthorized } from "../RpcGuards.ts"
import * as CallHeaders from "./callHeaders.ts"
import { splitLogin } from "./comfyAddress.ts"
import { now } from "./monotonic.ts"
import { type CallError, erase, flatClient } from "./erasedRpc.ts"
import { errorStatus, invalidAnswer, noAnswer, notJson } from "./http.ts"
import { adminTokenRefused } from "./tokenAuth.ts"

/** Transport options of a host's clients, over a WebSocket and over HTTP. */
export interface ProtocolOptions {
  readonly url: string
  readonly token?: Redacted.Redacted | undefined
  readonly headers?: Headers.Input | undefined
  readonly serialization?: Layer.Layer<RpcSerialization.RpcSerialization> | undefined
}

// Where the host is, and the headers for it: the caller's `own`, and with them
// the login that its URL may hold (see `comfyAddress`), unless the token or a
// header of the caller's is in its place.
const readOptions = (options: ProtocolOptions) => {
  // A page may give a path alone, which holds no login.
  const { login, url } = Result.match(Url.fromString(options.url), {
    onFailure: () => ({ login: Headers.empty, url: options.url }),
    onSuccess: (parsed) => {
      const split = splitLogin(parsed)
      return { login: split.login, url: split.url.href }
    }
  })
  const given = Headers.fromInput(options.headers)
  const { calls, connection: own } = CallHeaders.split(
    options.token === undefined ? given : Headers.set(given, "authorization", `Bearer ${Redacted.value(options.token)}`)
  )
  return { url, own, headers: { calls, connection: Headers.merge(login, own) } }
}

// Gives each call its headers (see `CallHeaders.ofCall`).
const withCallHeaders = (
  protocol: RpcClient.Protocol["Service"],
  headers: CallHeaders.Split
): RpcClient.Protocol["Service"] => ({
  ...protocol,
  send: (clientId, message, transferables) =>
    protocol.send(
      clientId,
      Predicate.isTagged(message, "Request")
        ? { ...message, headers: Record.toEntries<string, string>(CallHeaders.ofCall(headers, message.headers)) }
        : message,
      transferables
    )
})

// How long the HTTP request that tells a refused WebSocket from an unreachable
// host may take.
const refusalCheckTimeout = Duration.seconds(2)

// How long its answer stands. The client keeps reopening a socket that failed
// to open, and during an outage each try would ask the host again.
const refusalAnswerTtl = Duration.seconds(5)

interface RefusalAnswer {
  readonly at: Duration.Duration
  readonly refused: Option.Option<HttpClientError.StatusCodeError>
}

// The last answer while it stands, or a new one.
const freshAnswer = Effect.fnUntraced(function* (
  ask: Effect.Effect<Option.Option<HttpClientError.StatusCodeError>>,
  last: Option.Option<RefusalAnswer>
) {
  const started = yield* now
  if (Option.isSome(last) && Duration.isLessThan(Duration.subtract(started, last.value.at), refusalAnswerTtl)) {
    return [last.value.refused, last] as const
  }
  const refused = yield* ask
  return [refused, Option.some({ at: yield* now, refused })] as const
})

// A WebSocket never follows a redirect, so `fetch` is told not to follow one
// for the request that asks why a socket failed: it would otherwise send the
// token to another path of the host, the client's other headers anywhere, and
// report that place's 401 as the host's. A redirect `fetch` returns (status
// 3xx, or 0 in a browser) is no refusal. A client that follows redirects
// itself still does; `refusedAt` ignores the answer it gets.
const withoutRedirects = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.flatMap(Effect.serviceOption(FetchHttpClient.RequestInit), (init) =>
    Effect.provideService(effect, FetchHttpClient.RequestInit, {
      ...Option.getOrUndefined(init),
      redirect: "manual"
    })
  )

// A 401 or 403 answered at the socket's own URL; an app's client that follows
// redirects itself (`HttpClient.followRedirects`) may have reached another.
const refusedAt = (
  url: string,
  error: HttpClientError.HttpClientError
): Option.Option<HttpClientError.StatusCodeError> =>
  Predicate.isTagged(error.reason, "StatusCodeError") &&
  (error.reason.response.status === 401 || error.reason.response.status === 403) &&
  error.reason.response.url === url
    ? Option.some(error.reason)
    : Option.none()

// A host answers the upgrade of a WebSocket whose token it refuses with 401
// (403 for an `Origin` it refuses), which no WebSocket reports: the socket just
// fails to open, as it does when the host is down. So, after such a failure,
// the same request is made over HTTP, and a 401 or 403 there is kept as the
// failure's cause. One request runs at a time, and its answer stands for
// `refusalAnswerTtl`.
const tellingRefusals = Effect.fnUntraced(function* (
  socket: Socket.Socket,
  http: HttpClient.HttpClient,
  url: string,
  headers: Headers.Headers
) {
  const request = HttpClientRequest.setHeaders(HttpClientRequest.get(String.replace(url, /^ws/i, "http")), headers)
  const probeUrl = Option.match(HttpClientRequest.toUrl(request), { onNone: () => "", onSome: (parsed) => parsed.href })
  const ask = HttpClient.filterStatusOk(http)
    .execute(request)
    .pipe(
      withoutRedirects,
      Effect.as(Option.none<HttpClientError.StatusCodeError>()),
      Effect.catchTag("HttpClientError", (error) => Effect.succeed(refusedAt(probeUrl, error))),
      Effect.timeoutOrElse({ duration: refusalCheckTimeout, orElse: () => Effect.succeedNone })
    )
  const last = yield* SynchronizedRef.make(Option.none<RefusalAnswer>())
  const refusal = SynchronizedRef.modifyEffect(last, (previous) => freshAnswer(ask, previous))
  // Acquiring the reader opens the socket, and fails only when it cannot.
  const reader: Socket.Socket["reader"] = socket.reader.pipe(
    Effect.catchTag("SocketError", (error) =>
      Effect.flatMap(refusal, (refused) =>
        Effect.fail(
          Option.match(refused, {
            onNone: () => error,
            onSome: (cause) =>
              new Socket.SocketError({ reason: new Socket.SocketOpenError({ kind: "Unknown", cause }) })
          })
        )
      )
    )
  )
  return Socket.make({ reader, writer: socket.writer })
})

// The WebSocket close code for a message larger than the other side takes
// (RFC 6455 section 7.4.1); `ws` closes with it past its `maxPayload`.
const messageTooBig = 1009

const isTooBig = (reason: unknown): boolean =>
  Predicate.isTagged(reason, "SocketCloseError") &&
  Predicate.hasProperty(reason, "code") &&
  reason.code === messageTooBig

// The largest message a connection has sent, and the call that sent it: none
// for an `Ack`, an `Interrupt` or a ping, or once the host has answered it.
interface LargestMessage {
  readonly bytes: number
  readonly requestId: Option.Option<string | number>
}

const nothingSent: LargestMessage = { bytes: 0, requestId: Option.none() }

const utf8 = new TextEncoder()

const requestIdOf = (message: unknown): Option.Option<string | number> =>
  Predicate.isTagged(message, "Request") &&
  Predicate.hasProperty(message, "id") &&
  (Predicate.isString(message.id) || Predicate.isNumber(message.id))
    ? Option.some(message.id)
    : Option.none()

// Notes in `largest` each message that is larger than those before it. The
// limit counts bytes, so text is measured as the socket sends it; a character
// is at most three bytes, which spares most messages a second encoding.
const measuring = (
  serialization: RpcSerialization.RpcSerialization["Service"],
  largest: MutableRef.MutableRef<LargestMessage>
) =>
  RpcSerialization.RpcSerialization.of({
    ...serialization,
    makeUnsafe: (options) => {
      const parser = serialization.makeUnsafe(options)
      return {
        decode: (data) => parser.decode(data),
        encode: (message) => {
          const encoded = parser.encode(message)
          const before = MutableRef.get(largest).bytes
          if (encoded !== undefined && (Predicate.isString(encoded) ? encoded.length * 3 : encoded.length) > before) {
            const bytes = Predicate.isString(encoded) ? utf8.encode(encoded).length : encoded.length
            if (bytes > before) {
              MutableRef.set(largest, { bytes, requestId: requestIdOf(message) })
            }
          }
          return encoded
        }
      }
    }
  })

// A host closes the socket over a message larger than it accepts without
// saying which one, and every call in flight ends with it. The largest message
// sent is at least as large as the refused one, so the host cannot have taken
// it: its call alone fails as refused, with a `SocketWriteError`. The others
// keep the close as their error, since the host may have done what they asked.
// A stream the host has begun to answer is among them: it took that message, so
// a proxy closed the socket over one of the host's.
const tellingTooBig = (
  protocol: RpcClient.Protocol["Service"],
  largest: MutableRef.MutableRef<LargestMessage>
): RpcClient.Protocol["Service"] => ({
  ...protocol,
  run: (clientId, deliver) =>
    protocol.run(clientId, (response) => {
      if (Predicate.isTagged(response, "Chunk")) {
        const { bytes, requestId } = MutableRef.get(largest)
        if (Option.contains(requestId, response.requestId)) {
          MutableRef.set(largest, { bytes, requestId: Option.none() })
        }
      }
      // A message that does not decode leaves the socket open.
      if (
        !Predicate.isTagged(response, "ClientProtocolError") ||
        Predicate.isTagged(response.error.reason, "RpcClientDefect")
      ) {
        return deliver(response)
      }
      const { reason } = response.error
      const { requestId } = MutableRef.getAndSet(largest, nothingSent)
      if (!isTooBig(reason) || Option.isNone(requestId)) {
        return deliver(response)
      }
      const refused = new RpcClientError.RpcClientError({ reason: new Socket.SocketWriteError({ cause: reason }) })
      return Effect.andThen(deliver({ ...response, error: refused, requestIds: [requestId.value] }), deliver(response))
    })
})

// How long a host may say nothing before the client drops the socket and fails
// the calls on it, as long as a run waits for ComfyUI (`unreachableAfter`).
// Effect's client asks the host for a sign every 5 seconds, which arrives behind
// any message on its way, and counts a message once it has all of it. So this is
// also how long one message may take over a slow network, such as the node classes
// of a ComfyUI with many custom nodes. Effect's own limit is 5 seconds, and what
// takes longer than that fails each time it is asked for.
const silenceLimit = Duration.seconds(30)

/**
 * Builds an `RpcClient.Protocol` layer over an authenticated WebSocket. When
 * an `HttpClient` is provided too, a socket the host refused fails as an HTTP
 * call refused with that status does (see `tellingRefusals`). A socket the
 * host closed over a message larger than it accepts fails that message's call
 * alone as too large (see `tellingTooBig`). A host that says nothing for
 * `silenceLimit` is taken for gone.
 */
export const socketProtocolLayer = (
  options: ProtocolOptions
): Layer.Layer<RpcClient.Protocol, never, Socket.WebSocketConstructor> => {
  const { headers, own, url } = readOptions(options)
  const socket = Layer.effect(
    Socket.Socket,
    Effect.gen(function* () {
      // A WebSocket sends the login that its URL holds itself, and a browser's fails when it is given a header.
      const opened = yield* Socket.makeWebSocket(
        options.url,
        Record.isEmptyReadonlyRecord(own) ? undefined : { headers: own }
      )
      const http = yield* Effect.serviceOption(HttpClient.HttpClient)
      return Option.isSome(http) ? yield* tellingRefusals(opened, http.value, url, headers.connection) : opened
    })
  )
  const protocol = Effect.gen(function* () {
    const largest = MutableRef.make(nothingSent)
    const serialization = measuring(yield* RpcSerialization.RpcSerialization, largest)
    const plain = yield* Effect.provideService(
      RpcClient.makeProtocolSocket({ pingTimeout: silenceLimit }),
      RpcSerialization.RpcSerialization,
      serialization
    )
    return withCallHeaders(tellingTooBig(plain, largest), headers)
  })
  return Layer.effect(RpcClient.Protocol, protocol).pipe(
    Layer.provide([socket, options.serialization ?? RpcSerialization.layerJson])
  )
}

/** Builds an `RpcClient.Protocol` layer over authenticated HTTP (NDJSON streaming by default). */
export const httpProtocolLayer = (
  options: ProtocolOptions
): Layer.Layer<RpcClient.Protocol, never, HttpClient.HttpClient> => {
  const { headers, url } = readOptions(options)
  // An answer without an RPC body, a bare status or a page, is a failure the
  // caller can read (see `fromClientError`), not a body that fails to decode.
  const client = Layer.effect(
    HttpClient.HttpClient,
    Effect.gen(function* () {
      const { contentType } = yield* RpcSerialization.RpcSerialization
      return (yield* HttpClient.HttpClient).pipe(
        HttpClient.mapRequest((request) => HttpClientRequest.setHeaders(request, headers.connection)),
        HttpClient.filterStatusOk,
        HttpClient.filterOrFail(
          (response) =>
            Option.exists(Headers.get(response.headers, "content-type"), (type) =>
              String.startsWith(type, contentType)
            ),
          (response) =>
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.StatusCodeError({ request: response.request, response })
            })
        )
      )
    })
  )
  return Layer.effect(
    RpcClient.Protocol,
    Effect.map(RpcClient.Protocol, (protocol) => withCallHeaders(protocol, headers))
  ).pipe(
    Layer.provide(RpcClient.layerProtocolHttp({ url })),
    Layer.provide(client),
    Layer.provide(options.serialization ?? RpcSerialization.layerNdjson)
  )
}

// A host answers some HTTP calls with a bare status: 401 for a token it
// refused (before reading a large body, or a WebSocket's upgrade), 403 for a
// browser `Origin` it does not allow, 413 for a body past `maxBodySize`. A
// proxy in front of it may answer any of them too, a 403 most often, and 502.
const statusMessage = (status: number): string =>
  status === 401
    ? "The ComfyUI host refused the token"
    : status === 403
      ? "The ComfyUI host refused the request's Origin, or a proxy in front of it refused the request"
      : status === 413
        ? "The request is larger than the ComfyUI host accepts"
        : `The ComfyUI host answered ${status}`

// What an HTTP call got in place of an RPC answer, or a WebSocket that the host
// refused (`tellingRefusals`).
const answered = (error: RpcClientError.RpcClientError): HttpClientResponse.HttpClientResponse | undefined =>
  (Predicate.isTagged(error.reason, "HttpError") || Predicate.isTagged(error.reason, "SocketOpenError")) &&
  error.reason.cause instanceof HttpClientError.StatusCodeError
    ? error.reason.cause.response
    : undefined

// Why nothing answered a call, without the request that an HTTP client's error
// prints.
const whyUnanswered = ({ reason }: RpcClientError.RpcClientError): unknown =>
  !Predicate.isTagged(reason, "HttpError")
    ? reason
    : Predicate.hasProperty(reason.cause, "cause")
      ? reason.cause.cause
      : undefined

// `ComfyUnreachable`, `ErrorStatus` when the host answered an HTTP call with a
// bare status or refused the WebSocket, or `InvalidAnswer` when a page came in
// its place, such as a proxy's to sign in. A protocol defect, a bug on one side
// or the other, stays one. A call whose own message was too large for the host is
// no outage either: it is a 413 that names the limit, so the caller sends less or
// raises it. The calls that message took down with it are `ComfyUnreachable`:
// ComfyUI may have done what they asked.
const fromClientError = (error: RpcClientError.RpcClientError): Effect.Effect<never, ComfyRequestError> => {
  if (Predicate.isTagged(error.reason, "RpcClientDefect")) {
    return Effect.die(error)
  }
  if (Predicate.isTagged(error.reason, "SocketWriteError") && isTooBig(error.reason.cause)) {
    return Effect.fail(
      errorStatus(
        413,
        "The host closed the connection because this request was larger than it accepts; comfy serve sets that limit with --max-payload"
      )
    )
  }
  const response = answered(error)
  if (response === undefined) {
    return noAnswer("The ComfyUI host", whyUnanswered(error))
  }
  const { status } = response
  return Effect.fail(
    status < 300
      ? invalidAnswer(status, notJson(response), "The ComfyUI host")
      : errorStatus(status, statusMessage(status))
  )
}

const HostError = Schema.Union([Unauthorized, RateLimited, RpcClientError.RpcClientError])

/** Whether only a host, or the way to it, fails with `error`. */
export const isHostError = Schema.is(HostError)

/**
 * What only a host fails with, as the `ComfyRequestError` every procedure
 * declares, with what the caller can do about it.
 */
export const fromHostError = (error: typeof HostError.Type): Effect.Effect<never, ComfyRequestError> =>
  Match.valueTags(error, {
    Unauthorized: ({ message }) =>
      Effect.fail(
        errorStatus(
          401,
          message === adminTokenRefused
            ? "The ComfyUI host takes only its admin token for this call; comfy reads it from COMFY_HOST_ADMIN_TOKEN"
            : statusMessage(401)
        )
      ),
    RateLimited: ({ message, retryAfterMs }) =>
      Effect.fail(
        errorStatus(
          429,
          retryAfterMs === undefined
            ? message
            : `${message}: try again in ${Duration.format(Duration.millis(retryAfterMs))}`,
          { retryAfterMs }
        )
      ),
    RpcClientError: (failed) => fromClientError(failed)
  })

// Whether a call made with `Out`'s payload can be sent to `In` and `In`'s result
// read as `Out`'s: both unary or both streams, the success fits, and `Out`
// declares every service `In`'s schemas need, since a call's type asks for the
// services of the target's. The results are `true` or `false`, never `never`:
// a `never` would vanish from the union below and let a mismatch through.
type Forwards<In, Out> = [Rpc.ServicesClient<In>] extends [Rpc.ServicesClient<Out>]
  ? [Rpc.PayloadConstructor<Out>] extends [Rpc.PayloadConstructor<In>]
    ? [Rpc.SuccessSchema<In>] extends [RpcSchema.Stream<infer AIn, infer _EIn>]
      ? [Rpc.SuccessSchema<Out>] extends [RpcSchema.Stream<infer AOut, infer _EOut>]
        ? [AIn["Type"]] extends [AOut["Type"]]
          ? true
          : false
        : false
      : [Rpc.SuccessSchema<Out>] extends [RpcSchema.Stream<infer _AOut, infer _EOut>]
        ? false
        : [Rpc.Success<In>] extends [Rpc.Success<Out>]
          ? true
          : false
    : false
  : false

/**
 * The tags of the procedures of `TargetRpcs` that do not forward to `Rpcs`:
 * missing from it, or taking a payload or giving a result that does not fit.
 */
export type IncompatibleProcedures<Rpcs extends Rpc.Any, TargetRpcs extends Rpc.Any> = {
  readonly [Tag in TargetRpcs["_tag"]]: Tag extends Rpcs["_tag"]
    ? Forwards<Rpc.ExtractTag<Rpcs, Tag>, Rpc.ExtractTag<TargetRpcs, Tag>> extends true
      ? never
      : Tag
    : Tag
}[TargetRpcs["_tag"]]

/**
 * Nothing more when every target procedure forwards to `Rpcs`; otherwise a
 * property no mapper has, named so the call fails to compile saying which
 * procedures do not forward.
 */
export type ForwardsAll<Rpcs extends Rpc.Any, TargetRpcs extends Rpc.Any> = [
  IncompatibleProcedures<Rpcs, TargetRpcs>
] extends [never]
  ? unknown
  : { readonly "target procedures that do not forward to the client": IncompatibleProcedures<Rpcs, TargetRpcs> }

/**
 * Wraps a flat `RpcClient` so every unary effect, stream, and queue-backed
 * stream passes its failures through `mapError`.
 */
export const mapFlatClientErrors = <Rpcs extends Rpc.Any, EIn, TargetRpcs extends Rpc.Any, EOut = never>(
  client: RpcClient.RpcClient.Flat<Rpcs, EIn>,
  mapError: ((error: CallError<Rpcs> | EIn) => Effect.Effect<never, CallError<TargetRpcs> | EOut>) &
    ForwardsAll<Rpcs, TargetRpcs>
): RpcClient.RpcClient.Flat<TargetRpcs, EOut> => {
  const call = erase(client)
  const mapStream = (
    stream: Stream.Stream<unknown, CallError<Rpcs> | EIn>
  ): Stream.Stream<unknown, CallError<TargetRpcs> | EOut> =>
    stream.pipe(Stream.catch((error) => Stream.fromEffect(mapError(error))))
  return flatClient<TargetRpcs, EOut>((tag, payload, options) => {
    const result = call(tag, payload, options)
    return Stream.isStream(result) ? mapStream(result) : result.pipe(Effect.catch((error) => mapError(error)))
  })
}
