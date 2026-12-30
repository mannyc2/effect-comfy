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
  PubSub,
  RcRef,
  Record,
  Ref,
  Schedule,
  Schema,
  Scope,
  Semaphore,
  type Stream,
  SubscriptionRef,
  Tracer
} from "effect"
import { Headers, HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http"
import { Reactivity } from "effect/reactivity"
import { Socket } from "effect/socket"
import { featureFlags, decodeFrame, ServerEvent } from "./ComfyEvents.ts"
import { ComfyRequestError, ComfyUnreachable } from "./ComfyError.ts"
import { allReactivityKeys, ReactivityKeys } from "./ComfyRpcs.ts"
import * as ComfyAddress from "./internal/comfyAddress.ts"
import { now } from "./internal/monotonic.ts"
import { secureRandom } from "./internal/random.ts"
import * as SocketProbes from "./internal/socketProbes.ts"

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
   *
   * A user name and password (`https://me:secret@comfy.example.com`) are sent
   * as `Authorization: Basic`, unless `headers` has an `authorization` of its
   * own. They are in no request's URL, so in no log or span.
   */
  readonly baseUrl: URL
  /**
   * The WebSocket client id. A random one is made when it is left out.
   * ComfyUI sends a prompt's events only to the id that queued it, so a
   * program that keeps its id when it starts again gets the progress of its
   * earlier prompts too. Two connections at once need two ids.
   */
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
   * whatever events come. The streams of a client share one read of the
   * queue, which comes with every workflow that waits in it. Defaults to 5
   * seconds; it must be a finite duration longer than zero and shorter than
   * `unreachableAfter`.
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
   * `InvalidAnswer`, fails the stream at once.
   *
   * In a pool, it is also how long a call that asks several ComfyUIs, such as
   * `GetQueue`, waits for the answer of this one before it goes by the others,
   * and how long this one may send nothing of an upload that the pool reads.
   *
   * Defaults to 30 seconds; it must be a finite duration longer than zero.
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
 *   call, again once `closeAfter` closed it, and at the end of the layer.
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
    /** ComfyUI's address, without the login that `Options.baseUrl` may hold. */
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
    /**
     * What this library's own clients, hosts and pools over the connection share
     * (`internal/oncePerConnection.ts`). A copy with some members changed
     * (`{ ...connection, http }`) keeps it. Over a connection made by hand
     * without it, each has its own.
     *
     * @internal
     */
    readonly "~effect-comfy/ComfyConnection"?: Layer.MemoMap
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

// Nothing of a refused address is repeated, not even its scheme: one written
// without `http://`, `admin:password@host`, has the user name for its scheme.
const addressOf = (baseUrl: URL) =>
  Option.match(ComfyAddress.fromUrl(baseUrl), {
    onNone: () =>
      Effect.die(
        new InvalidOption({
          option: "baseUrl",
          value: "a URL of another scheme, or one without its http://",
          expected: "an http:, https:, ws: or wss: URL"
        })
      ),
    onSome: (address) => Effect.succeed(address)
  })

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

const unreachable = () => Effect.fail(new ComfyRequestError({ reason: new ComfyUnreachable({}) }))

// The defaults of `checkAfter` and `unreachableAfter`. A check is one GET for
// all streams of a client; half a minute rides out a proxy or tunnel reconnecting.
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

// The options that are durations, or the defaults of those left out.
const durationsOf = Effect.fnUntraced(function* (options: Options) {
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
    options.closeAfter === undefined ? Duration.infinity : yield* positiveDuration("closeAfter", options.closeAfter)
  return { checkAfter, closeAfter, connectTimeout, probeAfter, unreachableAfter }
})

// The length of the queue in the last `status` message of `events`, or `before`.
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
      const { checkAfter, closeAfter, connectTimeout, probeAfter, unreachableAfter } = yield* durationsOf(options)
      const random = yield* secureRandom
      const clientId = options.clientId ?? (yield* random.uuidV4())
      const { login, root } = yield* addressOf(options.baseUrl)
      const base = ComfyAddress.requestBase(root)
      const headers = Headers.merge(login, Headers.fromInput(options.headers))
      const requestHeaders = options.user === undefined ? headers : Headers.set(headers, "comfy-user", options.user)

      const queued = yield* Ref.make(Duration.zero)
      const promptUrl = `${base}/api/prompt`
      const queuesPrompt = ({ request, status }: HttpClientResponse.HttpClientResponse) =>
        request.method === "POST" && request.url === promptUrl && status >= 200 && status < 300
      const http = (yield* HttpClient.HttpClient).pipe(
        HttpClient.mapRequest((request) =>
          HttpClientRequest.setHeaders(HttpClientRequest.prependUrl(request, base), requestHeaders)
        ),
        HttpClient.transformResponse((response) =>
          Effect.flatMap(now, (sent) =>
            Effect.tap(response, (answer) =>
              queuesPrompt(answer) ? Ref.update(queued, (last) => Duration.max(last, sent)) : Effect.void
            )
          )
        )
      )
      const makeSocket = Socket.makeWebSocket(ComfyAddress.webSocketUrl(root, clientId), {
        openTimeout: connectTimeout,
        // Left out when there are none: a browser's WebSocket takes no headers.
        ...(Record.isEmptyReadonlyRecord(headers) ? {} : { headers })
      })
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
      // Unsafe on purpose: `invalidate` would leave the keys to a `withBatch`
      // that the layer is built in, which may be over. A listener that throws
      // must not end the socket.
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
        const heard = yield* Ref.make<SocketProbes.Heard>({
          at: since,
          queueRemaining: lastStatus(first, Option.none())
        })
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
            onSome: (every) =>
              Effect.raceFirst(
                read,
                SocketProbes.watch({
                  every,
                  heard: Ref.get(heard),
                  queued: Ref.get(queued),
                  http,
                  timeout: connectTimeout
                })
              )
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
        Effect.annotateLogs({ comfyui: base, clientId }),
        Effect.provideService(Socket.WebSocketConstructor, constructor)
      )

      // The socket reconnects for as long as the layer lives, and its fiber
      // ends only when the `reconnect` schedule does. The handle forgets a
      // fiber that ended, so the next `events` starts a new one. It is no part
      // of the call that opens it, nor of what the layer is built in, so it has
      // the layer's context, and no span above it.
      const socketFiber = yield* FiberHandle.make<void, never>()
      const runSocket = yield* Effect.updateContext(
        FiberHandle.runtime(socketFiber)(),
        (context: Context.Context<never>) => Context.omit(Tracer.ParentSpan)(context)
      )
      const keepConnected = Effect.andThen(
        setState(ConnectionState.cases.Connecting.make({})),
        Effect.forever(Effect.retry(connectOnce, options.reconnect ?? defaultReconnect))
      ).pipe(Effect.catch(() => setState(ConnectionState.cases.GaveUp.make({}))))
      const start = Effect.sync(() => runSocket(keepConnected, { onlyIfMissing: true }))

      // Held by all who listen, and for `closeAfter` more; then the socket is
      // closed. Who listens next waits until it is, so there is one at a time.
      const free = yield* Semaphore.make(1)
      const inUse = yield* RcRef.make({
        idleTimeToLive: closeAfter,
        acquire: Effect.acquireRelease(Semaphore.take(free, 1), () =>
          FiberHandle.clear(socketFiber).pipe(
            Effect.andThen(setState(ConnectionState.cases.Idle.make({}))),
            Effect.andThen(Semaphore.release(free, 1))
          )
        )
      })

      // A socket that gave up leaves nothing to wait for.
      const gaveUp = Effect.andThen(FiberHandle.awaitEmpty(socketFiber), unreachable())
      const events = Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          // Forked from the caller's scope so a failed or interrupted wait
          // unsubscribes at once instead of leaving an orphaned unbounded
          // subscription in a long-lived scope.
          const scope = yield* Scope.fork(yield* Scope.Scope)
          yield* Scope.provide(RcRef.get(inUse), scope)
          const subscription = yield* Scope.provide(PubSub.subscribe(pubsub), scope)
          yield* start
          yield* restore(
            Effect.raceFirst(connected.await, gaveUp).pipe(
              Effect.timeoutOrElse({ duration: connectTimeout, orElse: () => unreachable() })
            )
          ).pipe(Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))))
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
        unreachableAfter,
        "~effect-comfy/ComfyConnection": yield* Layer.makeMemoMap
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
