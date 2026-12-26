/**
 * Whether a connection's WebSocket still hears ComfyUI. ComfyUI sends nothing
 * on an idle socket and answers no ping, so once a socket has been silent for a
 * while, its queue is read over HTTP and held against what the socket told.
 * What `probeAfter` promises (`ComfyConnection.Options`) is kept here.
 */
import { Duration, Effect, Option, Result, Schema } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { Socket } from "effect/socket"
import { now } from "./monotonic.ts"

/**
 * When the socket last spoke, and the length of the queue in its last
 * `status` message. ComfyUI's first message on a socket is one.
 */
export interface Heard {
  readonly at: Duration.Duration
  readonly queueRemaining: Option.Option<number>
}

/** A socket to watch, and what to hold against it. */
export interface Watched {
  /** How long the socket may be silent, and how long there is between probes. */
  readonly every: Duration.Duration
  readonly heard: Effect.Effect<Heard>
  /**
   * When the last prompt ComfyUI took through the connection was sent, or zero.
   * ComfyUI tells every socket as it queues a prompt, after the request arrived,
   * so a socket that spoke since heard of it.
   */
  readonly queued: Effect.Effect<Duration.Duration>
  /** The connection's client. */
  readonly http: HttpClient.HttpClient
  /** How long ComfyUI may take to answer a probe. */
  readonly timeout: Duration.Duration
}

// What `GET /api/prompt` answers: the queue, as a `status` message gives it.
const QueueInfo = Schema.fromJsonString(Schema.Struct({ exec_info: Schema.Struct({ queue_remaining: Schema.Finite }) }))
const decodeQueueInfo = Schema.decodeUnknownEffect(QueueInfo)

// The length of ComfyUI's queue, or `None` for an answer that says nothing of
// it. Fails when ComfyUI does not answer within `timeout`, or answers that it
// cannot yet. No span is made of it: it is part of nothing a program asked for.
const probe = ({ http, timeout }: Watched) =>
  http.get("/api/prompt").pipe(
    // The body is read whatever the status, so the connection is free for the
    // next request; the status counts first, since the body of a proxy's 502
    // may break off.
    Effect.flatMap((response) =>
      Effect.flatMap(Effect.result(response.text), (body) =>
        Effect.andThen(
          HttpClientResponse.filterStatusOk(response),
          Effect.flatMap(Effect.fromResult(body), (text) => decodeQueueInfo(text))
        )
      )
    ),
    Effect.map((info) => Option.some(info.exec_info.queue_remaining)),
    Effect.timeout(timeout),
    Effect.catchIf(
      (error) => !HttpClient.isTransientError(error),
      () => Effect.succeedNone
    ),
    Effect.withTracerEnabled(false)
  )

// When a probe ended, and whether it found the socket behind.
interface Probed {
  readonly at: Duration.Duration
  readonly behind: boolean
}

// What ends a socket that a probe found untrustworthy, as Effect's `RpcClient`
// ends one whose pings go unanswered. The cause says why without naming
// ComfyUI's address.
const stale = (why: string) =>
  Effect.fail(new Socket.SocketError({ reason: new Socket.SocketReadError({ cause: why }) }))

// One look at the socket: sleeps until it has been silent for `every` since it
// last spoke and since the last probe, or else probes. Gives the last probe.
const look = Effect.fnUntraced(function* (
  socket: Watched,
  last: Option.Option<Probed>
): Effect.fn.Return<Option.Option<Probed>, Socket.SocketError> {
  const { every, heard, queued } = socket
  const before = yield* heard
  const since = Option.match(last, {
    onNone: () => before.at,
    onSome: (previous) => Duration.max(previous.at, before.at)
  })
  const wait = Duration.subtract(Duration.sum(since, every), yield* now)
  if (Duration.isPositive(wait)) {
    yield* Effect.sleep(wait)
    return last
  }
  const answer = yield* Effect.result(probe(socket))
  const after = yield* heard
  const at = yield* now
  // The socket spoke while the probe ran: it works.
  if (Duration.isGreaterThan(after.at, before.at)) {
    return Option.some({ at, behind: false })
  }
  if (Result.isFailure(answer)) {
    return yield* stale(`The WebSocket was silent for ${Duration.format(every)}, and ComfyUI did not answer`)
  }
  const missedPrompt = Duration.isGreaterThan(yield* queued, after.at)
  const missedChange = Option.exists(answer.success, (remaining) =>
    Option.exists(after.queueRemaining, (known) => known !== remaining)
  )
  const behind = missedPrompt || missedChange
  // A second probe that finds the socket behind, with nothing heard since the
  // first: the `status` message the first may have beaten did not come.
  if (behind && Option.exists(last, (previous) => previous.behind && !Duration.isGreaterThan(after.at, previous.at))) {
    return yield* stale("Two probes in a row found that the WebSocket missed a change of ComfyUI's queue")
  }
  return Option.some({ at, behind })
})

/** Watches a socket for as long as it lives, and fails once it is not to be trusted. */
export const watch = Effect.fnUntraced(function* (socket: Watched): Effect.fn.Return<never, Socket.SocketError> {
  let last = Option.none<Probed>()
  while (true) {
    last = yield* look(socket, last)
  }
})
