/**
 * ComfyUI's console log, followed as ComfyUI writes it. ComfyUI sends what
 * it writes to its console, in `logs` messages, to each client id that
 * subscribed with `PATCH /internal/logs/subscribe`, and keeps its last writes
 * (300 by default) for `GET /internal/logs/raw`. Both are routes ComfyUI
 * keeps for its own frontend, and says not to depend on.
 *
 * ComfyUI holds one subscription per client id, and a connection has one
 * client id, so the streams of a connection share one subscription, whichever
 * client, host or pool they come through: the last to end unsubscribes, as the
 * first to end would otherwise stop every other. ComfyUI drops the subscription of a
 * client id whose socket is gone when it next writes, and every subscription
 * when it restarts, so while a stream runs, the connection subscribes again
 * each time its socket connects again. What ComfyUI wrote meanwhile is lost.
 */
import { Array, Context, Duration, Effect, HashMap, Layer, Option, RcRef, Record, Ref, Semaphore, Stream } from "effect"
import { HttpBody, HttpClientRequest } from "effect/http"
import { ComfyConnection } from "../ComfyConnection.ts"
import type { ComfyRequestError } from "../ComfyError.ts"
import { ServerEvent } from "../ComfyEvents.ts"
import type { LogEntry } from "../ComfySchema.ts"
import { ComfyHttp } from "./http.ts"
import { ifRunning } from "./ifRunning.ts"
import { RawLogEntries } from "./logEntries.ts"
import { oncePerConnection } from "./oncePerConnection.ts"

/** ComfyUI's console log. */
export class Logs extends Context.Service<
  Logs,
  {
    /**
     * What ComfyUI writes to its console from the time the stream starts,
     * after the writes it still holds when `backlog` is true.
     */
    readonly follow: (options: { readonly backlog?: boolean | undefined }) => Stream.Stream<LogEntry, ComfyRequestError>
  }
>()("effect-comfy/internal/Logs") {}

// A write as ComfyUI timed it. The time holds no space, so no two writes
// share a key unless ComfyUI wrote the same text in the same microsecond.
const keyOf = (entry: LogEntry): string => `${entry.time} ${entry.text}`

// How many times each write is in the log ComfyUI sent.
const countWrites = (entries: ReadonlyArray<LogEntry>): HashMap.HashMap<string, number> =>
  HashMap.fromIterable(
    Record.toEntries(
      Record.map(
        Array.groupBy(entries, (entry) => keyOf(entry)),
        (writes) => writes.length
      )
    )
  )

// A live write, kept unless it is one the log already gave.
const unlessHeld = (
  held: HashMap.HashMap<string, number>,
  entry: LogEntry
): readonly [held: HashMap.HashMap<string, number>, kept: ReadonlyArray<LogEntry>] => {
  const key = keyOf(entry)
  return Option.match(HashMap.get(held, key), {
    onNone: () => [held, [entry]],
    onSome: (count) => [count === 1 ? HashMap.remove(held, key) : HashMap.set(held, key, count - 1), []]
  })
}

/**
 * The writes of `backlog`, then those of `live` it does not hold. What
 * ComfyUI wrote after it took the subscription, and before it answered with
 * its log, comes both ways; the live copy is dropped.
 */
export const afterBacklog = <E>(
  backlog: ReadonlyArray<LogEntry>,
  live: Stream.Stream<LogEntry, E>
): Stream.Stream<LogEntry, E> =>
  Stream.concat(
    Stream.fromIterable(backlog),
    Stream.mapAccum(
      live,
      () => countWrites(backlog),
      (held, entry) => unlessHeld(held, entry)
    )
  )

// How long a stream that ends, or a socket that connects again, waits for
// ComfyUI to answer.
const answerTimeout = Duration.seconds(5)

// Who holds the subscription of a connection's client id, and the turns of the requests that name it.
class Holders extends Context.Service<
  Holders,
  { readonly count: Ref.Ref<number>; readonly oneAtATime: Semaphore.Semaphore }
>()("effect-comfy/internal/logs/Holders") {}

const layerHolders = Layer.effect(Holders, Effect.all({ count: Ref.make(0), oneAtATime: Semaphore.make(1) }))

/** Needs the connection whose client id subscribes, and its REST API. */
export const layer: Layer.Layer<Logs, never, ComfyConnection | ComfyHttp> = Layer.effect(
  Logs,
  Effect.gen(function* () {
    const connection = yield* ComfyConnection
    const { getJson, send } = yield* ComfyHttp
    const subscribe = (enabled: boolean) =>
      send(
        HttpClientRequest.patch("/internal/logs/subscribe", {
          body: HttpBody.jsonUnsafe({ enabled, clientId: connection.clientId })
        })
      )

    // A stream may start while the last one is still unsubscribing, and both
    // requests name one client id. So they go one at a time, and a
    // subscription given up is left alone once somebody else holds it.
    const { count, oneAtATime } = yield* Holders
    const subscribeAlone = oneAtATime.withPermits(1)(subscribe(true))
    const unsubscribe = oneAtATime
      .withPermits(1)(Effect.flatMap(Ref.get(count), (holding) => (holding === 0 ? subscribe(false) : Effect.void)))
      .pipe(
        Effect.interruptible,
        Effect.timeout(answerTimeout),
        Effect.ignore({ log: "Debug", message: "ComfyUI's log could not be unsubscribed from" }),
        ifRunning
      )

    const subscription = yield* RcRef.make({
      acquire: Effect.gen(function* () {
        // Read before subscribing, so a reconnect that comes in between is seen.
        const events = yield* connection.events
        // Given up however the request ends: without an answer, it may have reached ComfyUI all the same.
        yield* Effect.acquireRelease(
          Ref.update(count, (holding) => holding + 1),
          () =>
            Effect.andThen(
              Ref.update(count, (holding) => holding - 1),
              unsubscribe
            )
        )
        yield* subscribeAlone
        yield* Effect.forkScoped(
          Stream.runForEach(
            Stream.filter(Stream.fromSubscription(events), (event) => ServerEvent.guards.Connected(event)),
            () =>
              ifRunning(subscribeAlone).pipe(
                Effect.timeout(answerTimeout),
                Effect.ignore({ log: "Warn", message: "ComfyUI's log could not be subscribed to again" })
              )
          )
        )
      })
    })

    const follow = ({ backlog }: { readonly backlog?: boolean | undefined }) =>
      Stream.unwrap(
        Effect.gen(function* () {
          // Read before subscribing, so nothing ComfyUI sends once it has the
          // subscription is missed.
          const events = yield* connection.events
          yield* RcRef.get(subscription)
          const live = Stream.flattenIterable(
            Stream.map(Stream.fromSubscription(events), (event) =>
              ServerEvent.guards.Logs(event) ? event.entries : []
            )
          )
          if (backlog !== true) {
            return live
          }
          const { entries } = yield* getJson("/internal/logs/raw", RawLogEntries)
          return afterBacklog(entries, live)
        })
      )

    return Logs.of({ follow })
  })
).pipe(Layer.provide(oncePerConnection(layerHolders)))
