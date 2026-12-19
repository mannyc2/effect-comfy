/**
 * Shared transport and error-mapping helpers for flat RPC clients
 * (`ComfyClient.layerRemote` and `effect-comfy/host`'s `ClusterClient`).
 */
import {
  Clock,
  Duration,
  Effect,
  Layer,
  Option,
  Predicate,
  Record,
  Redacted,
  Stream,
  String,
  SynchronizedRef
} from "effect"
import { FetchHttpClient, Headers, HttpClient, HttpClientError, HttpClientRequest } from "effect/http"
import { type Rpc, RpcClient, type RpcClientError, type RpcSchema, RpcSerialization } from "effect/rpc"
import { Socket } from "effect/socket"
import type { ComfyRequestError } from "../ComfyError.ts"
import { type CallError, type CallOptions, erase } from "./erasedRpc.ts"
import { errorStatus, unreachable } from "./http.ts"

/** WebSocket transport options shared by remote RPC client layers. */
export interface SocketProtocolOptions {
  readonly url: string
  readonly token?: Redacted.Redacted | undefined
  readonly headers?: Headers.Input | undefined
  readonly serialization?: Layer.Layer<RpcSerialization.RpcSerialization> | undefined
}

/** HTTP transport options shared by remote HTTP RPC client layers. */
export interface HttpProtocolOptions {
  readonly url: string
  readonly token?: Redacted.Redacted | undefined
  readonly headers?: Headers.Input | undefined
  readonly serialization?: Layer.Layer<RpcSerialization.RpcSerialization> | undefined
}

const mergedHeaders = (headers: Headers.Input | undefined, token: Redacted.Redacted | undefined): Headers.Headers => {
  const base = headers === undefined ? Headers.empty : Headers.fromInput(headers)
  return token === undefined ? base : Headers.set(base, "authorization", `Bearer ${Redacted.value(token)}`)
}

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

const now = Effect.map(Clock.monotonicTimeNanos, (nanos) => Duration.nanos(nanos))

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

/**
 * Builds an `RpcClient.Protocol` layer over an authenticated WebSocket. When
 * an `HttpClient` is provided too, a socket the host refused fails as an HTTP
 * call refused with that status does (see `tellingRefusals`).
 */
export const socketProtocolLayer = (
  options: SocketProtocolOptions
): Layer.Layer<RpcClient.Protocol, never, Socket.WebSocketConstructor> => {
  const headers = mergedHeaders(options.headers, options.token)
  const socket = Layer.effect(
    Socket.Socket,
    Effect.gen(function* () {
      const opened = yield* Socket.makeWebSocket(
        options.url,
        Record.isEmptyReadonlyRecord(headers) ? undefined : { headers }
      )
      const http = yield* Effect.serviceOption(HttpClient.HttpClient)
      return Option.isSome(http) ? yield* tellingRefusals(opened, http.value, options.url, headers) : opened
    })
  )
  return RpcClient.layerProtocolSocket().pipe(
    Layer.provide([socket, options.serialization ?? RpcSerialization.layerJson])
  )
}

/** Builds an `RpcClient.Protocol` layer over authenticated HTTP (NDJSON streaming by default). */
export const httpProtocolLayer = (
  options: HttpProtocolOptions
): Layer.Layer<RpcClient.Protocol, never, HttpClient.HttpClient> => {
  const headers = mergedHeaders(options.headers, options.token)
  const hasHeaders = !Record.isEmptyReadonlyRecord(headers)
  // A status the host answers without an RPC body is a failure the caller can
  // read (see `mapRpcClientError`), not a body that fails to decode.
  const client = Layer.effect(
    HttpClient.HttpClient,
    Effect.map(HttpClient.HttpClient, (base) =>
      HttpClient.filterStatusOk(
        hasHeaders ? HttpClient.mapRequest(base, (request) => HttpClientRequest.setHeaders(request, headers)) : base
      )
    )
  )
  return RpcClient.layerProtocolHttp({ url: options.url }).pipe(
    Layer.provide([client, options.serialization ?? RpcSerialization.layerNdjson])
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

// The status of an HTTP call the host answered with a bare status, or of a
// WebSocket it refused (`tellingRefusals`).
const answeredStatus = (error: RpcClientError.RpcClientError): number | undefined =>
  (Predicate.isTagged(error.reason, "HttpError") || Predicate.isTagged(error.reason, "SocketOpenError")) &&
  error.reason.cause instanceof HttpClientError.StatusCodeError
    ? error.reason.cause.response.status
    : undefined

/**
 * Maps an `RpcClientError` to `ComfyUnreachable`, or to `ErrorStatus` when the
 * host answered an HTTP call with a bare status or refused the WebSocket,
 * dying on a protocol defect.
 */
export const mapRpcClientError = (error: RpcClientError.RpcClientError): Effect.Effect<never, ComfyRequestError> => {
  if (Predicate.isTagged(error.reason, "RpcClientDefect")) {
    return Effect.die(error)
  }
  const status = answeredStatus(error)
  return Effect.fail(status === undefined ? unreachable() : errorStatus(status, statusMessage(status)))
}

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
  const wrapped = (tag: string, payload: unknown, options?: CallOptions) => {
    // For a queue the caller reads the one built below, so the stream feeding
    // it buffers one element: a second buffer of `streamBufferSize` would pull
    // about twice what a direct client pulls.
    const result = call(
      tag,
      payload,
      options?.asQueue === true ? { ...options, asQueue: false, streamBufferSize: 1 } : options
    )
    if (!Stream.isStream(result)) {
      return result.pipe(Effect.catch((error) => mapError(error)))
    }
    const stream = mapStream(result)
    // 16 is RpcClient's own default buffer for a stream. The queue's capacity
    // also caps how many elements one `Queue.takeN` gives.
    return options?.asQueue === true ? Stream.toQueue(stream, { capacity: options.streamBufferSize ?? 16 }) : stream
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- every procedure declares the target error channel; the rest of the result is the underlying client's own
  return wrapped as unknown as RpcClient.RpcClient.Flat<TargetRpcs, EOut>
}
