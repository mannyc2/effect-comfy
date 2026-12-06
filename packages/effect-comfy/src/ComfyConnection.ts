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
 * `state` reports the WebSocket's state as it changes, and a `ConnectionHooks`
 * provided to `layer` runs as it connects and disconnects, so an app can show
 * whether ComfyUI is reachable.
 *
 * Retries have one owner each. This module reconnects the WebSocket
 * (`reconnect`); queueing a workflow posts it a second time only when the
 * first answer was lost and the queue and history do not have it; a stream
 * following a prompt, and `QueueStatus`, check again while ComfyUI does not
 * answer, until `unreachableAfter`; a remote `ComfyClient` retries its RPC
 * socket's transient errors. Nothing else retries, so a caller that adds
 * `Effect.retry` around a call owns that retry. A `Run` retried with the same
 * prompt id follows the prompt ComfyUI already has rather than queueing it
 * again, unless that prompt was interrupted.
 *
 * @since 0.0.0
 */
import {
  Array,
  Cause,
  Clock,
  Context,
  Duration,
  Effect,
  Exit,
  FiberHandle,
  Formatter,
  Latch,
  Layer,
  Number,
  Option,
  pipe,
  PubSub,
  Record,
  Ref,
  Schedule,
  Schema,
  Scope,
  type Stream,
  String,
  SubscriptionRef
} from "effect"
import { Headers, HttpClient, HttpClientRequest, Url } from "effect/http"
import { Socket } from "effect/socket"
import { featureFlags, decodeFrame, ServerEvent } from "./ComfyEvents.ts"
import { ComfyRequestError, ComfyUnreachable } from "./ComfyError.ts"
import { secureRandom } from "./internal/random.ts"

/**
 * @since 0.0.0
 * @category models
 */
export interface Options {
  /**
   * ComfyUI's address, such as `http://127.0.0.1:8188`. A path is kept, for
   * servers behind a proxy; a query or a fragment is left out.
   */
  readonly baseUrl: URL
  /** The WebSocket client id. A random one is made when it is left out. */
  readonly clientId?: string | undefined
  /**
   * How long `events` waits for the WebSocket to connect, and how long one
   * try has in total to open the socket and receive ComfyUI's first message
   * before it counts as failed. Defaults to 10 seconds; it must be a finite
   * duration longer than zero.
   */
  readonly connectTimeout?: Duration.Input | undefined
  /**
   * When to try the WebSocket again after it fails to connect. Defaults to
   * quickly at first, then about every five seconds, with jitter. A
   * connection that stayed up for a second starts the schedule over, and the
   * next try comes at once; one that closed sooner counts as a try that
   * failed, so a server that closes every socket it takes is not tried in a
   * tight loop. When the schedule ends, the socket stays closed until the
   * next `events` call, and an `events` call waiting for it fails at once.
   */
  readonly reconnect?: Schedule.Schedule<unknown> | undefined
  /**
   * How long a stream following a prompt goes without news of it (an event
   * for the prompt, or a check) before it checks on it in the history and
   * the queue, so a prompt still ends when its events are lost, as when the
   * WebSocket is down. `QueueStatus` reads the queue at least as often,
   * whatever events come. Defaults to 5 seconds; it must be a finite duration
   * longer than zero and shorter than `unreachableAfter`.
   */
  readonly checkAfter?: Duration.Input | undefined
  /**
   * How long a stream following a prompt, or `QueueStatus`, keeps going while
   * ComfyUI does not answer its checks before it fails with the last check's
   * `ComfyRequestError`. It counts from when ComfyUI was last heard from (an
   * event or an answered check) before the first unanswered check; events
   * that come after do not stop it, and a check that gets no answer is given
   * only the time left. A `Run` whose caller can find its prompt again (by the
   * caller's prompt id, or the one `Queued` reported) leaves the prompt on
   * the server, for a `Run` with that id to follow to its end. A check that
   * fails for good, such as with `InvalidAnswer`, fails the stream at once.
   * Defaults to 30 seconds; it must be a finite duration longer than zero.
   */
  readonly unreachableAfter?: Duration.Input | undefined
  /**
   * The user whose saved workflows to read, on a ComfyUI started with
   * `--multi-user`: an id from its user list. Sent as the `comfy-user` header
   * with every request; ComfyUI reads it only for user data, and ignores it
   * without `--multi-user`.
   */
  readonly user?: string | undefined
  /**
   * Extra HTTP headers sent on every REST request and on the WebSocket
   * upgrade handshake (for example `Authorization`, reverse-proxy credentials,
   * or Comfy Cloud API keys). Never logged. WebSocket upgrade headers require
   * a Node or Bun `WebSocketConstructor`; omit in browsers.
   *
   * @since 0.0.3
   */
  readonly headers?: Headers.Input | undefined
}

/**
 * The state of a connection's WebSocket.
 *
 * - `Idle`: not opened yet; the first `events` call opens it.
 * - `Connecting`: trying to connect, on the `reconnect` schedule, since it
 *   was opened.
 * - `Connected`: connected; ComfyUI's events arrive.
 * - `Reconnecting`: a connection that was up closed, and it is trying again.
 *   What ComfyUI sends meanwhile is lost.
 * - `GaveUp`: the `reconnect` schedule ended without a connection. It stays
 *   closed until the next `events` call opens it again.
 *
 * @since 0.0.0
 * @category models
 */
export const ConnectionState = Schema.TaggedUnion({
  Idle: {},
  Connecting: {},
  Connected: {},
  Reconnecting: {},
  GaveUp: {}
})

/**
 * @since 0.0.0
 * @category models
 */
export type ConnectionState = typeof ConnectionState.Type

/**
 * Effects to run as a connection's WebSocket connects and disconnects, named
 * as `RpcClient.ConnectionHooks` names them. `layer` runs the ones it is
 * provided with, so providing this is how a program observes the connection.
 *
 * `onDisconnect` runs when a connection that was up closes, including when
 * the layer shuts down, so each follows an `onConnect`; a try that never
 * connects runs neither. Both run on the socket's fiber, before it reads on
 * or tries again, so keep them short. A hook that fails is logged and
 * ignored.
 *
 * @since 0.0.0
 * @category services
 */
export class ConnectionHooks extends Context.Service<
  ConnectionHooks,
  {
    readonly onConnect: Effect.Effect<void>
    readonly onDisconnect: Effect.Effect<void>
  }
>()("effect-comfy/ComfyConnection/ConnectionHooks") {}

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
    /**
     * The WebSocket's state now, then each change. Reading it does not open
     * the socket.
     */
    readonly state: Stream.Stream<ConnectionState>
    /** How long a stream following a prompt goes without news of it before it checks on it. */
    readonly checkAfter: Duration.Duration
    /** How long a stream following a prompt goes without answers from ComfyUI before it fails. */
    readonly unreachableAfter: Duration.Duration
  }
>()("effect-comfy/ComfyConnection") {}

/**
 * An option of `layer` has a value it cannot take, such as a `checkAfter` of
 * zero, which would read ComfyUI's history back to back. `layer` dies with
 * it: the program, not ComfyUI, has to change.
 *
 * @since 0.0.0
 * @category errors
 */
export class InvalidOption extends Schema.TaggedError<InvalidOption, { readonly brand: unique symbol }>()(
  "InvalidOption",
  { option: Schema.String, value: Schema.String, expected: Schema.String }
) {
  /**
   * @since 0.0.0
   */
  override get message(): string {
    return `The option ${this.option} is ${this.value}, but it must be ${this.expected}`
  }
}

const trimSlash = String.replace(/\/+$/, "")

// The base URL without its query and fragment, which no request sends: a
// request's path goes after the base's path, not into its query.
const rootOf = (baseUrl: URL): URL => pipe(baseUrl, Url.setSearch(""), Url.setHash(""))

const webSocketUrl = (root: URL, clientId: string): string =>
  pipe(
    root,
    Url.setProtocol(root.protocol === "https:" || root.protocol === "wss:" ? "wss:" : "ws:"),
    // Set as the path: resolved against the base instead, a path that starts
    // with `//` would name another host.
    Url.setPathname(`${trimSlash(root.pathname)}/ws`),
    Url.setUrlParams({ clientId })
  ).href

// The defaults of `connectTimeout` and `reconnect`. The jitter keeps many
// clients from reconnecting in step after ComfyUI restarts.
const defaultConnectTimeout = Duration.seconds(10)
const defaultReconnect = Schedule.min([Schedule.exponential("100 millis"), Schedule.spaced("5 seconds")]).pipe(
  Schedule.jittered
)

// How long a connection stays up before its close reconnects at once and
// starts `reconnect` over. One that closes sooner (a proxy that takes the
// socket, then drops it) counts as a try that failed.
const healthyUptime = Duration.seconds(1)

// A reading of the monotonic clock, so a change of the wall clock changes no uptime.
const now = Effect.map(Clock.monotonicTimeNanos, (nanos) => Duration.nanos(nanos))

const unreachable = () => Effect.fail(new ComfyRequestError({ reason: new ComfyUnreachable({}) }))

// The defaults of `checkAfter` and `unreachableAfter`. A check is one small
// GET; half a minute rides out a proxy or tunnel reconnecting.
const defaultCheckAfter = Duration.seconds(5)
const defaultUnreachableAfter = Duration.seconds(30)

const invalid = (option: string, input: unknown, expected: string) =>
  Effect.die(new InvalidOption({ option, value: Formatter.format(input), expected }))

// A zero, negative or infinite wait would check back to back, give up at
// once, or wait forever.
const positiveDuration = (option: string, input: Duration.Input) =>
  Option.match(Duration.fromInput(input), {
    onNone: () => invalid(option, input, "a duration"),
    onSome: (duration) =>
      Duration.isFinite(duration) && Duration.isPositive(duration)
        ? Effect.succeed(duration)
        : invalid(option, input, "a finite duration longer than zero")
  })

/**
 * Dies with `InvalidOption` when `connectTimeout`, `checkAfter` or
 * `unreachableAfter` is not a finite duration longer than zero, or
 * `checkAfter` is not shorter than `unreachableAfter`. Runs the
 * `ConnectionHooks` in its context, if any.
 *
 * @since 0.0.0
 * @category layers
 */
export const layer = (
  options: Options
): Layer.Layer<ComfyConnection, never, HttpClient.HttpClient | Socket.WebSocketConstructor> =>
  Layer.effect(
    ComfyConnection,
    Effect.gen(function* () {
      const connectTimeout = yield* positiveDuration("connectTimeout", options.connectTimeout ?? defaultConnectTimeout)
      const checkAfter = yield* positiveDuration("checkAfter", options.checkAfter ?? defaultCheckAfter)
      const unreachableAfter = yield* positiveDuration(
        "unreachableAfter",
        options.unreachableAfter ?? defaultUnreachableAfter
      )
      // A stream has to check on its prompt before it can give up on ComfyUI.
      if (!Duration.isLessThan(checkAfter, unreachableAfter)) {
        return yield* invalid(
          "checkAfter",
          options.checkAfter ?? defaultCheckAfter,
          `shorter than unreachableAfter (${Duration.format(unreachableAfter)})`
        )
      }
      const random = yield* secureRandom
      const clientId = options.clientId ?? (yield* random.uuidV4())
      const root = rootOf(options.baseUrl)
      const base = trimSlash(root.href)
      // Logs never carry credentials from the base URL.
      const loggedBase = trimSlash(pipe(root, Url.setUsername(""), Url.setPassword("")).href)
      const relative = HttpClient.mapRequest(yield* HttpClient.HttpClient, (request) =>
        HttpClientRequest.prependUrl(request, base)
      )
      const extraHeaders = options.headers === undefined ? Headers.empty : Headers.fromInput(options.headers)
      const hasExtraHeaders = !Record.isEmptyReadonlyRecord(extraHeaders)
      const withExtraHeaders = hasExtraHeaders
        ? HttpClient.mapRequest(relative, (request) => HttpClientRequest.setHeaders(request, extraHeaders))
        : relative
      const user = options.user
      const http =
        user === undefined
          ? withExtraHeaders
          : HttpClient.mapRequest(withExtraHeaders, (request) =>
              HttpClientRequest.setHeader(request, "comfy-user", user)
            )
      const makeSocket = Socket.makeWebSocket(
        webSocketUrl(root, clientId),
        hasExtraHeaders ? { openTimeout: connectTimeout, headers: extraHeaders } : { openTimeout: connectTimeout }
      )
      const constructor = yield* Socket.WebSocketConstructor

      // Unbounded on purpose: a stream that misses an event can miss how its
      // prompt ended, and a bounded hub would let one slow reader stall the
      // socket for every other. Each subscription lives only as long as the
      // stream reading it.
      const pubsub = yield* PubSub.unbounded<ServerEvent>()
      const connected = yield* Latch.make(false)
      const connects = yield* Ref.make(0)
      const state = yield* SubscriptionRef.make<ConnectionState>(ConnectionState.cases.Idle.make({}))
      const setState = (next: ConnectionState) => SubscriptionRef.set(state, next)
      const hooks = yield* Effect.serviceOption(ConnectionHooks)
      const runHook = (hook: (hooks: ConnectionHooks["Service"]) => Effect.Effect<void>) =>
        Option.match(hooks, {
          onNone: () => Effect.void,
          onSome: (provided) =>
            Effect.ignoreCause(hook(provided), { log: true, message: "A ComfyConnection hook failed" })
        })

      // A connection that is up, until it closes: reported, then reported
      // lost. When the layer shuts down it is not tried again.
      const up = Effect.acquireRelease(
        Effect.gen(function* () {
          yield* connected.open
          yield* Ref.update(connects, (count) => Number.increment(count))
          yield* setState(ConnectionState.cases.Connected.make({}))
          yield* runHook((provided) => provided.onConnect)
        }),
        (_, exit) =>
          Effect.andThen(
            Exit.hasInterrupts(exit) ? Effect.void : setState(ConnectionState.cases.Reconnecting.make({})),
            runHook((provided) => provided.onDisconnect)
          )
      )
      const publish = (frames: ReadonlyArray<string | Uint8Array>) =>
        PubSub.publishAll(pubsub, Array.getSomes(Array.map(frames, (frame) => decodeFrame(frame))))

      // Fails when the socket cannot connect, or closes soon after it did;
      // succeeds when a connection that was up for a while closes.
      const connectOnce = Effect.gen(function* () {
        const deadline = Duration.sum(yield* now, connectTimeout)
        const withinBudget = <A, E>(effect: Effect.Effect<A, E>) =>
          Effect.flatMap(now, (time) => {
            const left = Duration.subtract(deadline, time)
            return Duration.isPositive(left) ? Effect.timeout(effect, left) : Effect.fail(new Cause.TimeoutError())
          })
        const socket = yield* makeSocket
        const writer = yield* socket.writer
        const reader = yield* socket.reader
        yield* withinBudget(writer.write(featureFlags))
        // ComfyUI answers a connection with a status message. A server that
        // takes the socket and says nothing gets only the time left in this
        // try's `connectTimeout` budget.
        const first = yield* withinBudget(reader.pull)
        const since = yield* now
        yield* up
        yield* PubSub.publish(pubsub, ServerEvent.cases.Connected.make({}))
        yield* publish(first)
        const closed = yield* Effect.flip(Effect.forever(Effect.flatMap(reader.pull, (frame) => publish(frame))))
        if (Duration.isLessThan(Duration.subtract(yield* now, since), healthyUptime)) {
          return yield* closed
        }
        return yield* Effect.logDebug("ComfyUI WebSocket closed; reconnecting", closed)
      }).pipe(
        Effect.scoped,
        Effect.ensuring(connected.close),
        Effect.tapError((error) =>
          Effect.logDebug("Could not connect to ComfyUI's WebSocket, or it closed at once; retrying", error)
        ),
        Effect.annotateLogs({ comfyui: loggedBase, clientId }),
        Effect.provideService(Socket.WebSocketConstructor, constructor)
      )

      // The socket reconnects for as long as the layer lives, and its fiber
      // ends only when the `reconnect` schedule does. The handle forgets a
      // fiber that ended, so the next `events` starts a new one.
      const socketFiber = yield* FiberHandle.make<void, never>()
      const keepConnected = Effect.andThen(
        setState(ConnectionState.cases.Connecting.make({})),
        Effect.forever(Effect.retry(connectOnce, options.reconnect ?? defaultReconnect))
      ).pipe(Effect.catch(() => setState(ConnectionState.cases.GaveUp.make({}))))
      const start = FiberHandle.run(socketFiber, keepConnected, { onlyIfMissing: true })

      // A socket that gave up leaves nothing to wait for.
      const gaveUp = Effect.andThen(FiberHandle.awaitEmpty(socketFiber), unreachable())
      const events = Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          // Forked from the caller's scope so a failed or interrupted wait
          // unsubscribes at once instead of leaving an orphaned unbounded
          // subscription in a long-lived scope.
          const subscriptionScope = yield* Scope.fork(yield* Scope.Scope)
          const subscription = yield* Scope.provide(PubSub.subscribe(pubsub), subscriptionScope)
          yield* restore(
            Effect.andThen(
              start,
              Effect.raceFirst(connected.await, gaveUp).pipe(
                Effect.timeoutOrElse({ duration: connectTimeout, orElse: () => unreachable() })
              )
            )
          ).pipe(Effect.onError((cause) => Scope.close(subscriptionScope, Exit.failCause(cause))))
          return subscription
        })
      )

      return ComfyConnection.of({
        baseUrl: root,
        clientId,
        http,
        events,
        connects: Ref.get(connects),
        state: SubscriptionRef.changes(state),
        checkAfter,
        unreachableAfter
      })
    })
  )
