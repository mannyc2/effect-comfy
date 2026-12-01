/**
 * Where a ComfyUI server is and how to reach it: its REST API and its
 * WebSocket.
 *
 * `layer` needs an `HttpClient` and a `Socket.WebSocketConstructor`, so the
 * platform (Node, Bun, a browser) picks the transport. The WebSocket opens on
 * the first `events` call and stays open for the life of the layer, with
 * reconnects. ComfyUI sends a prompt's progress only to the socket whose
 * client id queued it, so every prompt queued through this connection carries
 * `clientId`.
 *
 * Retries have one owner each. This module reconnects the WebSocket
 * (`reconnect`); queueing a workflow posts it a second time only when the
 * first answer was lost and the queue and history do not have it; a remote
 * `ComfyClient` retries its RPC socket's transient errors. Nothing else
 * retries, so a caller that adds `Effect.retry` around a call owns that
 * retry.
 *
 * @since 0.0.0
 */
import {
  Array,
  Context,
  Duration,
  Effect,
  FiberHandle,
  Latch,
  Layer,
  Number,
  PubSub,
  Ref,
  Schedule,
  type Scope,
  String
} from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { Socket } from "effect/socket"
import { featureFlags, decodeFrame, ServerEvent } from "./ComfyEvents.ts"
import { ComfyRequestError, ComfyUnreachable } from "./ComfyError.ts"
import { secureRandom } from "./internal/random.ts"

/**
 * @since 0.0.0
 * @category models
 */
export interface Options {
  /** ComfyUI's address, such as `http://127.0.0.1:8188`. A path is kept, for servers behind a proxy. */
  readonly baseUrl: URL
  /** The WebSocket client id. A random one is made when it is left out. */
  readonly clientId?: string | undefined
  /** How long `events` waits for the WebSocket to connect. Defaults to 10 seconds. */
  readonly connectTimeout?: Duration.Input | undefined
  /**
   * When to try the WebSocket again after it fails to connect. Defaults to
   * quickly at first, then about every five seconds, with jitter. A
   * connection that was up starts the schedule over. When the schedule ends,
   * the socket stays closed until the next `events` call.
   */
  readonly reconnect?: Schedule.Schedule<unknown> | undefined
  /**
   * The user whose saved workflows to read, on a ComfyUI started with
   * `--multi-user`: an id from its user list. Sent as the `comfy-user` header
   * with every request; ComfyUI reads it only for user data, and ignores it
   * without `--multi-user`.
   */
  readonly user?: string | undefined
}

/**
 * @since 0.0.0
 * @category services
 */
export class ComfyConnection extends Context.Service<
  ComfyConnection,
  {
    readonly baseUrl: URL
    readonly clientId: string
    /** An `HttpClient` whose request URLs are relative to `baseUrl`. */
    readonly http: HttpClient.HttpClient
    /**
     * Subscribes to the server's events. The subscription starts before the
     * effect succeeds, so nothing sent after that is missed; the effect waits
     * until the WebSocket is connected.
     */
    readonly events: Effect.Effect<PubSub.Subscription<ServerEvent>, ComfyRequestError, Scope.Scope>
    /**
     * How many times the WebSocket has connected. A change means ComfyUI may
     * have restarted, with other custom nodes or models. Reading it does not
     * open the socket.
     */
    readonly connects: Effect.Effect<number>
  }
>()("effect-comfy/ComfyConnection") {}

const trimSlash = String.replace(/\/+$/, "")

const webSocketUrl = (baseUrl: URL, clientId: string): string => {
  const url = new URL(`${trimSlash(baseUrl.pathname)}/ws`, baseUrl)
  url.protocol = baseUrl.protocol === "https:" ? "wss:" : "ws:"
  url.searchParams.set("clientId", clientId)
  return url.href
}

// The defaults of `connectTimeout` and `reconnect`. The jitter keeps many
// clients from reconnecting in step after ComfyUI restarts.
const defaultConnectTimeout = Duration.seconds(10)
const defaultReconnect = Schedule.min([Schedule.exponential("100 millis"), Schedule.spaced("5 seconds")]).pipe(
  Schedule.jittered
)

/**
 * @since 0.0.0
 * @category layers
 */
export const layer = (
  options: Options
): Layer.Layer<ComfyConnection, never, HttpClient.HttpClient | Socket.WebSocketConstructor> =>
  Layer.effect(
    ComfyConnection,
    Effect.gen(function* () {
      const random = yield* secureRandom
      const clientId = options.clientId ?? (yield* random.uuidV4())
      const base = trimSlash(options.baseUrl.href)
      const relative = HttpClient.mapRequest(yield* HttpClient.HttpClient, (request) =>
        HttpClientRequest.prependUrl(request, base)
      )
      const user = options.user
      const http =
        user === undefined
          ? relative
          : HttpClient.mapRequest(relative, (request) => HttpClientRequest.setHeader(request, "comfy-user", user))
      const makeSocket = Socket.makeWebSocket(webSocketUrl(options.baseUrl, clientId))
      const constructor = yield* Socket.WebSocketConstructor

      // Unbounded on purpose: a stream that misses an event can miss how its
      // prompt ended, and a bounded hub would let one slow reader stall the
      // socket for every other. Each subscription lives only as long as the
      // stream reading it.
      const pubsub = yield* PubSub.unbounded<ServerEvent>()
      const connected = yield* Latch.make(false)
      const connects = yield* Ref.make(0)
      const publish = (frames: ReadonlyArray<string | Uint8Array>) =>
        PubSub.publishAll(pubsub, Array.getSomes(Array.map(frames, (frame) => decodeFrame(frame))))

      // Fails when the socket cannot connect; succeeds when a connection
      // that was up closes.
      const connectOnce = Effect.gen(function* () {
        const socket = yield* makeSocket
        const writer = yield* socket.writer
        const reader = yield* socket.reader
        yield* writer.write(featureFlags)
        // ComfyUI answers a connection with a status message.
        const first = yield* reader.pull
        yield* connected.open
        yield* Ref.update(connects, (count) => Number.increment(count))
        yield* PubSub.publish(pubsub, ServerEvent.cases.Connected.make({}))
        yield* publish(first)
        yield* Effect.forever(Effect.flatMap(reader.pull, (frame) => publish(frame))).pipe(
          Effect.catch((error) => Effect.logDebug("ComfyUI WebSocket closed; reconnecting", error))
        )
      }).pipe(
        Effect.scoped,
        Effect.ensuring(connected.close),
        Effect.tapError((error) => Effect.logDebug("Could not connect to ComfyUI's WebSocket; retrying", error)),
        Effect.annotateLogs({ comfyui: base, clientId }),
        Effect.provideService(Socket.WebSocketConstructor, constructor)
      )

      // The socket reconnects for as long as the layer lives. The handle
      // forgets a fiber that ended, so the next `events` starts a new one.
      const socketFiber = yield* FiberHandle.make()
      const keepConnected = Effect.forever(Effect.retry(connectOnce, options.reconnect ?? defaultReconnect))
      const start = FiberHandle.run(socketFiber, keepConnected, { onlyIfMissing: true })

      const timeout = options.connectTimeout ?? defaultConnectTimeout
      const events = Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(pubsub)
        yield* start
        yield* connected.await.pipe(
          Effect.timeoutOrElse({
            duration: timeout,
            orElse: () => Effect.fail(new ComfyRequestError({ reason: new ComfyUnreachable({}) }))
          })
        )
        return subscription
      })

      return ComfyConnection.of({ baseUrl: options.baseUrl, clientId, http, events, connects: Ref.get(connects) })
    })
  )
