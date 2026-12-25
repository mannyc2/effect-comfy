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
 * Each time the WebSocket connects, the connection invalidates every key of
 * `ComfyRpcs.ReactivityKeys` in its `Reactivity`, so queries keyed on them
 * read again what may have changed while nothing listened. The handlers over
 * the connection invalidate in the same one after a write. `layer` uses
 * Effect's own `Reactivity.layer`, which a program builds once: atoms, Effect
 * UI queries and SQL clients in the program share it.
 *
 * ComfyUI sends nothing on an idle socket and answers no ping, so a socket
 * whose far side is gone without closing it (a tunnel that died, a proxy or
 * NAT that dropped it) would read as `Connected` forever. When the socket
 * has been silent for `probeAfter`, the connection asks ComfyUI over HTTP
 * whether it missed anything, and opens a new socket when it did, or when
 * ComfyUI does not answer.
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
  Result,
  Schedule,
  Schema,
  Scope,
  type Stream,
  String,
  SubscriptionRef
} from "effect"
import { Headers, HttpClient, HttpClientRequest, HttpClientResponse, Url } from "effect/http"
import { Reactivity } from "effect/reactivity"
import { Socket } from "effect/socket"
import { featureFlags, decodeFrame, ServerEvent } from "./ComfyEvents.ts"
import { ComfyRequestError, ComfyUnreachable } from "./ComfyError.ts"
import { allReactivityKeys, ReactivityKeys } from "./ComfyRpcs.ts"
import { secureRandom } from "./internal/random.ts"

/**
 * @since 0.0.0
 * @category models
 */
export interface Options {
  /**
   * ComfyUI's address, such as `http://127.0.0.1:8188`. A path is kept, for
   * servers behind a proxy; a query or a fragment is left out. ComfyUI's own
   * `/api` does not belong here: every request adds it. A `ws:` or
   * `wss:` address is read as its `http:` or `https:` twin; any other scheme
   * dies with an `InvalidOption` that does not repeat the address, which may
   * hold a password.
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
   * only the time left. It counts anew after a time in which nothing was
   * asked, as when a laptop slept or a browser froze the tab. A `Run` whose
   * caller can find its prompt again (by the caller's prompt id, or the one
   * `Queued` reported) leaves the prompt on the server, for a `Run` with that
   * id to follow to its end. A check that fails for good, such as with
   * `InvalidAnswer`, fails the stream at once. Defaults to 30 seconds; it must
   * be a finite duration longer than zero.
   */
  readonly unreachableAfter?: Duration.Input | undefined
  /**
   * How long the WebSocket goes without a message before the connection asks
   * ComfyUI for its queue (`GET /api/prompt`) to learn whether the socket still
   * works. ComfyUI sends every socket a `status` message as its queue
   * changes, so a socket that works hears of every change, and of every
   * prompt queued.
   *
   * The socket is closed and opened again, as when it drops, when ComfyUI
   * does not answer within `connectTimeout`, or answers with a status that
   * means try later (408, 429, 500, 502, 503, 504); and when two probes in a
   * row, with nothing heard in between, find it behind: ComfyUI's queue is
   * not the length the socket's last `status` message gave, or a prompt was
   * queued through this connection since the socket last spoke. One probe is
   * not enough, as the `status` message may be on its way. A socket that
   * speaks while a probe runs works, whatever the answer. An answer the
   * connection cannot read (from a server without `GET /api/prompt`, or one that
   * refuses the request) says nothing of the queue.
   *
   * Probes come every `probeAfter` while the socket stays silent. A socket
   * that misses only changes other clients make, while the queue is back to
   * the length it knows at each probe, goes unnoticed; a stream following a
   * prompt still ends through its own checks (`checkAfter`). Defaults to 30
   * seconds; it must be a finite duration longer than zero, or `false`, which
   * turns probing off. A test that moves a `TestClock` by `probeAfter` plus
   * `connectTimeout` in one step times a probe out before a real server can
   * answer it, and the socket reconnects for nothing; such a test turns
   * probing off, as `FakeComfy`'s own connection does.
   *
   * @since 0.0.4
   */
  readonly probeAfter?: Duration.Input | false | undefined
  /**
   * How long the WebSocket stays open after the last stream that listens has
   * ended. The next one opens it again. By default it stays open for as long as
   * the layer lives.
   *
   * A program that runs for long and calls ComfyUI now and then sets it, so that
   * a ComfyUI that stops when nobody is connected to it can stop
   * (`effect-comfy/local`).
   *
   * @since 0.0.10
   */
  readonly closeAfter?: Duration.Input | undefined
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
 * - `Idle`: not open; the next `events` call opens it. It is so until the first
 *   call, and again once `closeAfter` closed it.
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
    /**
     * Where writes through this connection, and the connection itself,
     * invalidate `ComfyRpcs.ReactivityKeys`.
     */
    readonly reactivity: Reactivity.Reactivity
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
// request's path goes after the base's path, not into its query. A ws: or
// wss: address names the same server, but no HTTP client sends a request to
// one, so requests go to its http: or https: twin; any other scheme reaches no
// ComfyUI at all.
const httpProtocols: Record.ReadonlyRecord<string, string> = {
  "http:": "http:",
  "https:": "https:",
  "ws:": "http:",
  "wss:": "https:"
}

// Nothing of a refused address is repeated, not even its scheme: one written
// without `http://`, `admin:password@host`, has the user name for its scheme.
const rootOf = (baseUrl: URL) =>
  Option.match(Record.get(httpProtocols, baseUrl.protocol), {
    onNone: () =>
      Effect.die(
        new InvalidOption({
          option: "baseUrl",
          value: "a URL of another scheme, or one without its http://",
          expected: "an http:, https:, ws: or wss: URL"
        })
      ),
    onSome: (protocol) => Effect.succeed(pipe(baseUrl, Url.setProtocol(protocol), Url.setSearch(""), Url.setHash("")))
  })

const webSocketUrl = (root: URL, clientId: string): string =>
  pipe(
    root,
    Url.setProtocol(root.protocol === "https:" ? "wss:" : "ws:"),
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

// The default of `probeAfter`. A probe is one small GET, so an idle
// connection costs ComfyUI two a minute.
const defaultProbeAfter = Duration.seconds(30)

const invalid = (option: string, input: unknown, expected: string) =>
  Effect.die(new InvalidOption({ option, value: Formatter.format(input), expected }))

// A zero, negative or infinite wait would check back to back, give up at
// once, or wait forever. `alternative` names what else the option takes.
const positiveDuration = (option: string, input: Duration.Input, alternative = "") =>
  Option.match(Duration.fromInput(input), {
    onNone: () => invalid(option, input, `a duration${alternative}`),
    onSome: (duration) =>
      Duration.isFinite(duration) && Duration.isPositive(duration)
        ? Effect.succeed(duration)
        : invalid(option, input, `a finite duration longer than zero${alternative}`)
  })

// What `GET /api/prompt` answers: the queue, as a `status` message gives it.
const QueueInfo = Schema.fromJsonString(Schema.Struct({ exec_info: Schema.Struct({ queue_remaining: Schema.Finite }) }))
const decodeQueueInfo = Schema.decodeUnknownEffect(QueueInfo)

// When the socket last spoke, and the length of the queue in its last
// `status` message. ComfyUI's first message on a socket is one.
interface Heard {
  readonly at: Duration.Duration
  readonly queueRemaining: Option.Option<number>
}

// When the last probe ended, and whether it found the socket behind.
interface Probed {
  readonly at: Duration.Duration
  readonly behind: boolean
}

const lastStatus = (events: ReadonlyArray<ServerEvent>, before: Option.Option<number>): Option.Option<number> =>
  Option.match(
    Array.findLast(events, (event) => ServerEvent.guards.Status(event)),
    {
      onNone: () => before,
      onSome: (status) => Option.some(status.queueRemaining)
    }
  )

const decode = (frames: ReadonlyArray<string | Uint8Array>) =>
  Array.getSomes(Array.map(frames, (frame) => decodeFrame(frame)))

// What ends a socket that a probe found untrustworthy, as Effect's
// `RpcClient` ends one whose pings go unanswered. The cause says why without
// naming ComfyUI's address.
const stale = (why: string) =>
  Effect.fail(new Socket.SocketError({ reason: new Socket.SocketReadError({ cause: why }) }))

/**
 * `layer`, over the `Reactivity` it is given: for a program, or a test, that
 * has one of its own. `ComfyClient.layerFromConnection` makes the client over
 * it.
 *
 * @since 0.0.5
 * @category layers
 */
export const layerWithoutReactivity = (
  options: Options
): Layer.Layer<ComfyConnection, never, HttpClient.HttpClient | Socket.WebSocketConstructor | Reactivity.Reactivity> =>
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
      const probeAfter =
        options.probeAfter === false
          ? Option.none<Duration.Duration>()
          : Option.some(yield* positiveDuration("probeAfter", options.probeAfter ?? defaultProbeAfter, ", or false"))
      const closeAfter =
        options.closeAfter === undefined
          ? Option.none<Duration.Duration>()
          : Option.some(yield* positiveDuration("closeAfter", options.closeAfter))
      const random = yield* secureRandom
      const clientId = options.clientId ?? (yield* random.uuidV4())
      const root = yield* rootOf(options.baseUrl)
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
      const withUser =
        user === undefined
          ? withExtraHeaders
          : HttpClient.mapRequest(withExtraHeaders, (request) =>
              HttpClientRequest.setHeader(request, "comfy-user", user)
            )
      // When the last prompt ComfyUI took through this connection was sent.
      // ComfyUI sends every socket a `status` message as it queues a prompt,
      // after the request arrived, so a socket that spoke since heard of it.
      const queued = yield* Ref.make(Option.none<Duration.Duration>())
      const promptUrl = HttpClientRequest.prependUrl(HttpClientRequest.post("/api/prompt"), base).url
      const noteQueued = (sent: Duration.Duration, answer: HttpClientResponse.HttpClientResponse) =>
        answer.request.method === "POST" &&
        answer.request.url === promptUrl &&
        answer.status >= 200 &&
        answer.status < 300
          ? Ref.update(queued, (last) =>
              Option.some(Option.match(last, { onNone: () => sent, onSome: (time) => Duration.max(time, sent) }))
            )
          : Effect.void
      const http = Option.isNone(probeAfter)
        ? withUser
        : HttpClient.transformResponse(withUser, (response) =>
            Effect.flatMap(now, (sent) => Effect.tap(response, (answer) => noteQueued(sent, answer)))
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
      const reactivity = yield* Reactivity.Reactivity
      // Unsafe on purpose: this fiber has the context of whoever opened the
      // socket, so `invalidate` would leave the keys to their `withBatch`,
      // which may be over. A listener that throws must not end the socket.
      const refresh = (keys: ReadonlyArray<string>) =>
        Effect.ignoreCause(
          Effect.sync(() => reactivity.invalidateUnsafe(keys)),
          { log: true, message: "A Reactivity listener failed" }
        )
      const setState = (next: ConnectionState) =>
        Effect.andThen(
          SubscriptionRef.set(state, next),
          refresh(ConnectionState.guards.Connected(next) ? allReactivityKeys : [ReactivityKeys.connection])
        )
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
          Effect.gen(function* () {
            yield* connected.close
            if (!Exit.hasInterrupts(exit)) {
              yield* setState(ConnectionState.cases.Reconnecting.make({}))
            }
            yield* runHook((provided) => provided.onDisconnect)
          })
      )
      // ComfyUI's queue as `GET /api/prompt` gives it, or `None` for an answer
      // that says nothing of it. Fails when ComfyUI does not answer within
      // `connectTimeout`, or answers that it cannot yet.
      const probe = http.get("/api/prompt").pipe(
        // The body is read whatever the status, so the connection is free
        // for the next request; the status counts first, since the body of a
        // proxy's 502 may break off.
        Effect.flatMap((response) =>
          Effect.flatMap(Effect.result(response.text), (body) =>
            Effect.andThen(
              HttpClientResponse.filterStatusOk(response),
              Effect.flatMap(Effect.fromResult(body), (text) => decodeQueueInfo(text))
            )
          )
        ),
        Effect.map((info) => Option.some(info.exec_info.queue_remaining)),
        Effect.timeout(connectTimeout),
        Effect.catchIf(
          (error) => !HttpClient.isTransientError(error),
          () => Effect.succeedNone
        )
      )

      // One look at a socket that may have gone silent: it sleeps until the
      // socket has been silent for `every` since it last spoke and since the
      // last probe, or else probes. It fails when the socket is not to be
      // trusted.
      const lookAt = Effect.fnUntraced(function* (
        heard: Ref.Ref<Heard>,
        probed: Ref.Ref<Option.Option<Probed>>,
        every: Duration.Duration
      ) {
        const before = yield* Ref.get(heard)
        const last = yield* Ref.get(probed)
        const since = Option.match(last, {
          onNone: () => before.at,
          onSome: (previous) => Duration.max(previous.at, before.at)
        })
        const wait = Duration.subtract(Duration.sum(since, every), yield* now)
        if (Duration.isPositive(wait)) {
          return yield* Effect.sleep(wait)
        }
        const answer = yield* Effect.result(probe)
        const after = yield* Ref.get(heard)
        const at = yield* now
        // The socket spoke while the probe ran: it works.
        if (Duration.isGreaterThan(after.at, before.at)) {
          return yield* Ref.set(probed, Option.some({ at, behind: false }))
        }
        if (Result.isFailure(answer)) {
          return yield* stale(`The WebSocket was silent for ${Duration.format(every)}, and ComfyUI did not answer`)
        }
        const queuedSince = Option.exists(yield* Ref.get(queued), (sent) => Duration.isGreaterThan(sent, after.at))
        const queueMoved = Option.exists(answer.success, (remaining) =>
          Option.exists(after.queueRemaining, (known) => known !== remaining)
        )
        const behind = queuedSince || queueMoved
        // A second probe that finds the socket behind, with nothing heard
        // since the first: the `status` message the first may have beaten
        // did not come.
        if (
          behind &&
          Option.exists(last, (previous) => previous.behind && !Duration.isGreaterThan(after.at, previous.at))
        ) {
          return yield* stale("Two probes in a row found that the WebSocket missed a change of ComfyUI's queue")
        }
        return yield* Ref.set(probed, Option.some({ at, behind }))
      })

      // Fails once the socket is not to be trusted; runs as long as the socket.
      const watch = Effect.fnUntraced(function* (heard: Ref.Ref<Heard>, every: Duration.Duration) {
        const probed = yield* Ref.make(Option.none<Probed>())
        return yield* Effect.forever(lookAt(heard, probed, every))
      })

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
        const first = decode(yield* withinBudget(reader.pull))
        const since = yield* now
        const heard = yield* Ref.make<Heard>({ at: since, queueRemaining: lastStatus(first, Option.none()) })
        yield* up
        yield* PubSub.publish(pubsub, ServerEvent.cases.Connected.make({}))
        yield* PubSub.publishAll(pubsub, first)
        // Every frame counts as the socket speaking, the ones this client
        // does not use too.
        const read = Effect.forever(
          Effect.flatMap(reader.pull, (frames) => {
            const events = decode(frames)
            return Effect.andThen(
              Effect.flatMap(now, (at) =>
                Ref.update(heard, (last) => ({ at, queueRemaining: lastStatus(events, last.queueRemaining) }))
              ),
              PubSub.publishAll(pubsub, events)
            )
          })
        )
        const closed = yield* Effect.flip(
          Option.match(probeAfter, {
            onNone: () => read,
            onSome: (every) => Effect.raceFirst(read, watch(heard, every))
          })
        )
        if (Duration.isLessThan(Duration.subtract(yield* now, since), healthyUptime)) {
          return yield* closed
        }
        return yield* Effect.logDebug("ComfyUI WebSocket closed; reconnecting", closed)
      }).pipe(
        Effect.scoped,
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

      // Closes the socket once nobody has listened for `closeAfter`. A listener
      // counts itself first and then ends the wait. When the wait is over already,
      // ending it waits until the socket is closed, and `start` opens a new one.
      const listeners = yield* Ref.make(0)
      const closing = yield* FiberHandle.make<void, never>()
      const closeUnused = Effect.uninterruptible(
        Effect.flatMap(Ref.get(listeners), (count) =>
          count > 0
            ? Effect.void
            : Effect.andThen(FiberHandle.clear(socketFiber), setState(ConnectionState.cases.Idle.make({})))
        )
      )
      const listening = Option.match(closeAfter, {
        onNone: () => Effect.void,
        onSome: (time) =>
          Effect.andThen(
            Effect.acquireRelease(
              Ref.update(listeners, (count) => Number.increment(count)),
              () =>
                Effect.flatMap(
                  Ref.updateAndGet(listeners, (count) => Number.decrement(count)),
                  (count) =>
                    count > 0 ? Effect.void : FiberHandle.run(closing, Effect.andThen(Effect.sleep(time), closeUnused))
                )
            ),
            FiberHandle.clear(closing)
          )
      })

      // A socket that gave up leaves nothing to wait for.
      const gaveUp = Effect.andThen(FiberHandle.awaitEmpty(socketFiber), unreachable())
      const events = Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          // Forked from the caller's scope so a failed or interrupted wait
          // unsubscribes at once instead of leaving an orphaned unbounded
          // subscription in a long-lived scope.
          const subscriptionScope = yield* Scope.fork(yield* Scope.Scope)
          yield* Scope.provide(listening, subscriptionScope)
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
        reactivity,
        checkAfter,
        unreachableAfter
      })
    })
  )

/**
 * Reaches the ComfyUI at `baseUrl`, by HTTP and by one WebSocket. The
 * WebSocket opens on the first `events` call, and again when it drops, on the
 * `reconnect` schedule.
 *
 * Dies with `InvalidOption` when `connectTimeout`, `checkAfter`,
 * `unreachableAfter` or `closeAfter` is not a finite duration longer than zero, `probeAfter`
 * is neither that nor `false`, or `checkAfter` is not shorter than
 * `unreachableAfter`. Runs the `ConnectionHooks` in its context, if any.
 *
 * It invalidates in Effect's `Reactivity.layer`: merge that layer into the
 * program to read or listen to the same one.
 *
 * @since 0.0.0
 * @category layers
 */
export const layer = (
  options: Options
): Layer.Layer<ComfyConnection, never, HttpClient.HttpClient | Socket.WebSocketConstructor> =>
  layerWithoutReactivity(options).pipe(Layer.provide(Reactivity.layer))
