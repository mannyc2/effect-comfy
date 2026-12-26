/**
 * A ComfyUI that a test plays, as a connection sees it: its WebSockets, its
 * queue and `/api/prompt` do what the test says. It is in process, so the test
 * clock moves through every wait of the connection.
 */
import { Array, Context, Effect, Layer, MutableRef, Option, PubSub, Queue, Schedule, Schema, Stream } from "effect"
import { Headers, HttpClient, type HttpClientRequest, HttpClientResponse } from "effect/http"
import { Socket } from "effect/socket"
import { TestClock } from "effect/testing"
import { ComfyConnection } from "../src/index.ts"
import * as Network from "./network.ts"

/**
 * What becomes of each WebSocket the connection asks for:
 *
 * - `greets`: it opens, and ComfyUI sends its queue, as a real one does.
 * - `refuses`: it is closed before it opens.
 * - `hangs`: its handshake is never answered, as when a firewall drops it,
 *   until the test calls `openSockets`.
 * - `mute`: it opens, and nothing is ever said on it: a server that is not
 *   ComfyUI, or a proxy that lost ComfyUI.
 * - `drops`: it greets, then closes at once, as a proxy that cannot keep it.
 */
export type Sockets = "greets" | "refuses" | "hangs" | "mute" | "drops"

const readyStates = { greets: 1, refuses: 3, hangs: 0, mute: 1, drops: 1 } as const

// One WebSocket, with the test at its other end.
const playedSocket = (sockets: Sockets, onHello: (self: Played) => void): Played => {
  const listeners = new Map<string, (event: Socket.WebSocketEvent) => void>()
  const tell = (type: string, event: Socket.WebSocketEvent) => listeners.get(type)?.(event)
  const state = MutableRef.make<number>(readyStates[sockets])
  const self: Played = {
    socket: {
      get readyState() {
        return MutableRef.get(state)
      },
      addEventListener: (type, listener) => {
        listeners.set(type, listener)
      },
      removeEventListener: (type) => {
        listeners.delete(type)
      },
      close: () => {
        MutableRef.set(state, 3)
      },
      send: () => onHello(self)
    },
    open: () => {
      MutableRef.set(state, 1)
      tell("open", {})
    },
    say: (data) => tell("message", { data }),
    drop: () => {
      MutableRef.set(state, 3)
      tell("close", { code: 1006 })
    },
    isOpen: () => MutableRef.get(state) === 1
  }
  return self
}

interface Played {
  readonly socket: Socket.WebSocketLike
  readonly open: () => void
  readonly say: (frame: string) => void
  readonly drop: () => void
  readonly isOpen: () => boolean
}

/** What reached ComfyUI, or tried to: a request or a WebSocket. */
export interface Reached {
  readonly url: string
  readonly headers: Headers.Headers
}

const decodeHeaders = Schema.decodeUnknownOption(
  Schema.Struct({ headers: Schema.Record(Schema.String, Schema.String) })
)

// The headers a WebSocket is asked for with, if any: a browser's takes none.
const headersOf = (options: unknown): Headers.Headers =>
  Option.match(decodeHeaders(options), {
    onNone: () => Headers.empty,
    onSome: ({ headers }) => Headers.fromInput(headers)
  })

const answers = (request: HttpClientRequest.HttpClientRequest, body: string) =>
  Effect.sync(() => HttpClientResponse.fromWeb(request, new Response(body)))

/** A connection to a ComfyUI that the test plays. Without options, a socket is probed after 30 seconds. */
export const make = Effect.fnUntraced(function* (
  options: Partial<ComfyConnection.Options> = {},
  hooks?: Partial<ComfyConnection.ConnectionHooks["Service"]>
) {
  const queue = MutableRef.make(0)
  const route = MutableRef.make<Network.Route>(Network.passes)
  const sockets = MutableRef.make<Sockets>("greets")
  const opened = MutableRef.make<ReadonlyArray<Played>>([])
  // The sockets that hear what ComfyUI says.
  const hearing = MutableRef.make<ReadonlyArray<Played>>([])
  const reached = MutableRef.make<ReadonlyArray<Reached>>([])
  const probes = MutableRef.make(0)

  const queueInfo = () => `{"exec_info":{"queue_remaining":${MutableRef.get(queue)}}}`
  const status = () => `{"type":"status","data":{"status":${queueInfo()}}}`
  const tellAll = (frame: string) => Array.forEach(MutableRef.get(hearing), (played) => played.say(frame))

  const webSocket: Socket.WebSocketConstructor["Service"] = (url, given) => {
    MutableRef.update(reached, (all) => [...all, { url, headers: headersOf(given) }])
    const kind = MutableRef.get(sockets)
    const played = playedSocket(kind, (self) => {
      if (kind === "greets" || kind === "drops") {
        MutableRef.update(hearing, (all) => [...all, self])
        self.say(status())
      }
      if (kind === "drops") {
        self.drop()
      }
    })
    MutableRef.update(opened, (all) => [...all, played])
    return played.socket
  }

  const http = HttpClient.make((request, url) =>
    Effect.suspend(() => {
      MutableRef.update(reached, (all) => [...all, { url: url.href, headers: request.headers }])
      if (request.method === "POST") {
        MutableRef.update(queue, (length) => length + 1)
        tellAll(status())
        return answers(request, '{"prompt_id":"p","number":1,"node_errors":{}}')
      }
      MutableRef.increment(probes)
      return MutableRef.get(route).answer(
        request,
        Effect.suspend(() => answers(request, queueInfo()))
      )
    })
  )

  const context = yield* Layer.build(
    ComfyConnection.layer({ baseUrl: new URL("http://comfy.test"), ...options }).pipe(
      Layer.provide([
        Layer.succeed(HttpClient.HttpClient, http),
        Layer.succeed(Socket.WebSocketConstructor, (url, given) => webSocket(url, given)),
        Layer.succeed(ComfyConnection.ConnectionHooks, {
          onConnect: hooks?.onConnect ?? Effect.void,
          onDisconnect: hooks?.onDisconnect ?? Effect.void
        })
      ])
    )
  )
  const connection = Context.get(context, ComfyConnection.ComfyConnection)

  return {
    connection,
    /** Each change of the socket's state from now on. */
    states: Effect.tap(Stream.toQueue(connection.state, { capacity: "unbounded" }), (states) => Queue.take(states)),
    /** Subscribes, and reads the greeting: `Connected`, then the queue. */
    greeted: Effect.tap(connection.events, (events) => PubSub.takeBetween(events, 2, 2)),
    /** Listens until `events` gives up or the test ends, and says how it ended. */
    listen: Effect.forkChild(Effect.exit(Effect.scoped(connection.events))),
    /** What becomes of the next sockets. */
    setSockets: (next: Sockets) => Effect.sync(() => MutableRef.set(sockets, next)),
    /** Answers the handshakes that hang. */
    openSockets: Effect.sync(() => Array.forEach(MutableRef.get(opened), (played) => played.open())),
    /** Closes the sockets that are open. */
    dropSockets: Effect.sync(() =>
      Array.forEach(
        Array.filter(MutableRef.get(opened), (played) => played.isOpen()),
        (played) => played.drop()
      )
    ),
    /** The open sockets hear nothing more, and nothing reports them closed, as when a NAT forgets them. */
    cutOff: Effect.sync(() => MutableRef.set(hearing, [])),
    /** Another client changes the queue, and ComfyUI tells every socket. */
    setQueue: (length: number) =>
      Effect.sync(() => {
        MutableRef.set(queue, length)
        tellAll(status())
      }),
    /** The queue changes, and ComfyUI has yet to `tell` the sockets. */
    setQueueUntold: (length: number) => Effect.sync(() => MutableRef.set(queue, length)),
    tell: Effect.sync(() => tellAll(status())),
    /** A custom node's message, which says nothing of the queue. */
    chatter: Effect.sync(() => tellAll('{"type":"crystools.monitor","data":{}}')),
    /** What becomes of each probe, `GET /api/prompt`. */
    answerProbes: (next: Network.Route) => Effect.sync(() => MutableRef.set(route, next)),
    /** Queues a prompt through the connection. */
    queuePrompt: connection.http.post("/api/prompt"),
    /** How many probes and how many sockets there have been. */
    counts: Effect.sync(() => ({ probes: MutableRef.get(probes), sockets: MutableRef.get(opened).length })),
    reached: Effect.sync(() => MutableRef.get(reached))
  }
})

/**
 * Waits until a connection is set to probe its socket in `seconds`. A probe's
 * answer comes through a promise, or over the network, and the test clock waits
 * for neither. Any fiber that sleeps as long passes for the connection.
 */
export const probesAgainIn = (seconds: number) =>
  TestClock.testClockWith((clock) => {
    const at = clock.stateUnsafe().timestamp + seconds * 1000
    return Effect.suspend(() =>
      Effect.fromOption(Array.findFirst(clock.stateUnsafe().sleeps, ([wakesAt]) => wakesAt === at))
    ).pipe(Effect.retry({ times: 400, schedule: Schedule.spaced("5 millis") }), TestClock.withLive)
  })

/** Lets `seconds` pass in which nothing is said, on the socket there is or on the new one that a probe led to. */
export const silence = (seconds = 30) => Effect.andThen(TestClock.adjust(`${seconds} seconds`), probesAgainIn(30))
