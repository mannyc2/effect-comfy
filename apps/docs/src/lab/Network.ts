/**
 * A network inside the page. Servers listen on it, a client's requests and
 * sockets reach them a moment later, and any server's cable can be pulled. What
 * runs on it can't tell it from a real one, and it notes all that goes by.
 */
import {
  Array,
  Clock,
  Context,
  Deferred,
  Effect,
  Fiber,
  HashMap,
  Layer,
  Option,
  Predicate,
  PubSub,
  Schema,
  type Scope,
  Stream,
  String,
  Function
} from "effect"
import {
  FetchHttpClient,
  HttpEffect,
  type HttpMiddleware,
  HttpServer,
  HttpServerRequest,
  type HttpServerResponse
} from "effect/http"
import { NetAddress } from "effect/net"
import { Socket } from "effect/socket"

/** Something that went over a cable, or failed to. */
export const Traffic = Schema.TaggedUnion({
  Requested: {
    host: Schema.String,
    method: Schema.String,
    path: Schema.String,
    /** The JSON that was sent with it. */
    text: Schema.optional(Schema.String)
  },
  Answered: {
    host: Schema.String,
    method: Schema.String,
    path: Schema.String,
    status: Schema.Int,
    text: Schema.String
  },
  /** A request, or a socket on its way to open, that found no server. */
  Failed: { host: Schema.String, method: Schema.String, path: Schema.String },
  Connected: { host: Schema.String },
  /** A message over a socket: its text, or empty for one of bytes. */
  Heard: { host: Schema.String, text: Schema.String },
  /** What the server sent when the cable was out. It can't know. */
  Lost: { host: Schema.String, text: Schema.String },
  Dropped: { host: Schema.String },
  Pulled: { host: Schema.String },
  Plugged: { host: Schema.String }
})
export type Traffic = typeof Traffic.Type

export interface Noted {
  /** In milliseconds since the network is up. */
  readonly at: number
  readonly traffic: Traffic
}

export class Network extends Context.Service<
  Network,
  {
    /** Cuts what goes over the cable now, and keeps anything new from getting through. */
    readonly pull: (host: string) => Effect.Effect<void>
    readonly plug: (host: string) => Effect.Effect<void>
    /** All that goes by from now on. It begins with a `Pulled` for each cable that is out by then. */
    readonly traffic: Stream.Stream<Noted>
  }
>()("docs/Network") {}

type EventType = "open" | "message" | "error" | "close"
type Listener = (event: Socket.WebSocketEvent) => void

const states = { connecting: 0, open: 1, closing: 2, closed: 3 }

/** One end of a socket. What comes before anyone listens waits. */
class End implements Socket.WebSocketLike {
  readyState = states.connecting
  private listeners: ReadonlyArray<{ readonly type: EventType; readonly listener: Listener; readonly once: boolean }> =
    []
  private waiting: ReadonlyArray<Socket.WebSocketEvent> = []
  private readonly carry: (data: string | Uint8Array<ArrayBuffer>) => void
  private readonly hangUp: (code: number, reason: string) => void

  constructor(carry: (data: string | Uint8Array<ArrayBuffer>) => void, hangUp: (code: number, reason: string) => void) {
    this.carry = carry
    this.hangUp = hangUp
  }

  addEventListener(type: EventType, listener: Listener, options?: { readonly once?: boolean }): void {
    this.listeners = [...this.listeners, { type, listener, once: options?.once === true }]
    if (type === "message") {
      const { waiting } = this
      this.waiting = []
      for (const event of waiting) {
        this.tell(event)
      }
    }
  }
  removeEventListener(type: EventType, listener: Listener): void {
    this.listeners = Array.filter(this.listeners, (each) => each.type !== type || each.listener !== listener)
  }
  send(data: string | Uint8Array<ArrayBuffer>): void {
    if (this.readyState === states.open) {
      this.carry(data)
    }
  }
  close(code = 1005, reason = ""): void {
    if (this.readyState < states.closing) {
      this.readyState = states.closing
      this.hangUp(code, reason)
    }
  }
  /** Something reached this end. */
  tell(event: Socket.WebSocketEvent): void {
    if (this.readyState === states.closed) {
      return
    }
    if (event.type === "message" && !Array.some(this.listeners, ({ type }) => type === "message")) {
      this.waiting = [...this.waiting, event]
      return
    }
    if (event.type === "open" || event.type === "close") {
      this.readyState = event.type === "open" ? states.open : states.closed
    }
    for (const each of this.listeners) {
      if (each.type === event.type) {
        if (each.once) {
          this.removeEventListener(each.type, each.listener)
        }
        each.listener(event)
      }
    }
  }
}

interface Server {
  readonly answer: (request: Request) => Promise<Response>
  /** Tells whether it takes the socket, or answers that it doesn't. */
  readonly accept: (request: Request, end: Socket.WebSocketLike) => Effect.Effect<boolean>
}

/** What leads to a server, whether or not one listens yet. */
class Cable {
  server: Server | undefined
  isIn = true
  /** How to end everything that is on its way. */
  private readonly cuts = new Set<() => void>()

  during(cut: () => void): () => void {
    this.cuts.add(cut)
    return () => void this.cuts.delete(cut)
  }
  pull(): void {
    this.isIn = false
    for (const cut of this.cuts) {
      cut()
    }
    this.cuts.clear()
  }
}

const pulled = (host: string) => Traffic.cases.Pulled.make({ host })

/** The way over the network, one way. It is long enough to be seen. */
const usual = 45

export class Wires extends Context.Service<
  Wires,
  { readonly to: (host: string) => Cable; readonly note: (traffic: Traffic) => void; readonly latency: number }
>()("docs/Network/Wires") {}

const layerWires = (latency: number) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const clock = yield* Clock.Clock
      const start = clock.currentTimeMillisUnsafe()
      const noted = yield* PubSub.unbounded<Noted>()
      let cables = HashMap.empty<string, Cable>()
      const to = (host: string): Cable =>
        Option.getOrElse(HashMap.get(cables, host), () => {
          const cable = new Cable()
          cables = HashMap.set(cables, host, cable)
          return cable
        })
      const note = (traffic: Traffic): void =>
        void PubSub.publishUnsafe(noted, { at: clock.currentTimeMillisUnsafe() - start, traffic })
      return Context.make(Wires, { to, note, latency }).pipe(
        Context.add(Network, {
          pull: (host) =>
            Effect.sync(() => {
              if (to(host).isIn) {
                note(pulled(host))
                to(host).pull()
              }
            }),
          plug: (host) =>
            Effect.sync(() => {
              if (!to(host).isIn) {
                to(host).isIn = true
                note(Traffic.cases.Plugged.make({ host }))
              }
            }),
          traffic: Stream.unwrap(
            Effect.map(PubSub.subscribe(noted), (coming) => {
              const out = Array.filter(Array.fromIterable(cables), ([, { isIn }]) => !isIn)
              const at = clock.currentTimeMillisUnsafe() - start
              return Stream.concat(
                Stream.fromIterable(Array.map(out, ([host]) => ({ at, traffic: pulled(host) }))),
                Stream.fromSubscription(coming)
              )
            })
          )
        })
      )
    })
  )

const pathOf = ({ pathname, search }: URL): string => `${pathname}${search}`
type Message = Pick<Request | Response, "headers" | "text">
const isText = ({ headers }: Message): boolean =>
  String.startsWith(headers.get("content-type") ?? "", "application/json")

/** What a browser says when nothing answers, whatever the reason is. */
class Unreached extends Schema.TaggedError<Unreached, { readonly brand: unique symbol }>()("Unreached", {}) {
  override get message(): string {
    return "Failed to fetch"
  }
}

/**
 * What a message says, if it is a text, and the message to hand on, since a body
 * is read once. That is the clone and not the message itself, which in Node 22.19
 * (undici 6.21.2) loses its body as soon as a clone of it is garbage.
 */
const opened = <M extends Message & { readonly clone: () => M }>(
  message: M
): Effect.Effect<{ readonly handedOn: M; readonly said: { readonly text?: string } }> =>
  isText(message)
    ? Effect.suspend(() => {
        const handedOn = message.clone()
        return Effect.map(
          Effect.promise(() => message.text()),
          (text) => ({ handedOn, said: { text } })
        )
      })
    : Effect.succeed({ handedOn: message, said: {} })

/** `fetch`, over the network. `FetchHttpClient.layer` uses it. */
export const layerFetch = Layer.effect(
  FetchHttpClient.Fetch,
  Effect.gen(function* () {
    const { latency, note, to } = yield* Wires
    const answered = Effect.fnUntraced(function* (request: Request) {
      const url = new URL(request.url)
      const cable = to(url.host)
      const about = { host: url.host, method: request.method, path: pathOf(url) }
      const cut = yield* Deferred.make<never, Unreached>()
      const keep = cable.during(() => Deferred.doneUnsafe(cut, Effect.fail(new Unreached())))

      const trip = Effect.gen(function* () {
        const sent = yield* opened(request)
        note(Traffic.cases.Requested.make({ ...about, ...sent.said }))
        yield* Effect.sleep(latency)
        const { isIn, server } = cable
        if (server === undefined || !isIn || (yield* Deferred.isDone(cut))) {
          return yield* new Unreached()
        }
        // A clone's own signal no longer tells that the caller hung up once garbage has been collected.
        const onward = new Request(sent.handedOn, { signal: request.signal })
        const { handedOn, said } = yield* opened(yield* Effect.promise(() => server.answer(onward)))
        const { text = "" } = said
        yield* Effect.sleep(latency)
        if (yield* Deferred.isDone(cut)) {
          note(Traffic.cases.Lost.make({ host: url.host, text }))
          return yield* new Unreached()
        }
        note(Traffic.cases.Answered.make({ ...about, status: handedOn.status, text }))
        return handedOn
      })
      // Nobody waits for it once the cable is out, but it goes on, and what the server says gets lost.
      const going = yield* Effect.forkDetach(trip)
      return yield* Effect.raceFirst(Fiber.join(going), Deferred.await(cut)).pipe(
        Effect.tapError(() => Effect.sync(() => note(Traffic.cases.Failed.make(about)))),
        Effect.ensuring(Effect.sync(() => keep()))
      )
    })
    const run = Effect.runPromiseWith(yield* Effect.context())
    return (input: RequestInfo | URL, init?: RequestInit) => run(answered(new Request(input, init)))
  })
)

const gone = { type: "close", code: 1006, reason: "" } as const
const message = (data: string | Uint8Array<ArrayBuffer>) =>
  ({ type: "message", data: Predicate.isString(data) ? data : data.slice().buffer }) as const

/** `new WebSocket`, over the network. */
export const layerSockets = Layer.effect(
  Socket.WebSocketConstructor,
  Effect.gen(function* () {
    const { latency, note, to } = yield* Wires
    const run = Effect.runForkWith(yield* Effect.context())
    // Both ends hear what the other sends in the order it was sent.
    const later = (tell: () => void) => void run(Effect.andThen(Effect.sleep(latency), Effect.sync(tell)))
    return Socket.WebSocketConstructor.of((address, options) => {
      // What a socket is opened with besides an address, which a server has. A page's own can't send it.
      const headers = Predicate.isString(options) || Array.isArray(options) ? undefined : options?.headers
      const url = new URL(address)
      const { host } = url
      const cable = to(host)

      let keep: () => void = Function.constVoid
      const over = () => {
        keep()
        keep = Function.constVoid
      }
      const client: End = new End(
        (data) => later(() => server.tell(message(data))),
        (code, reason) => {
          over()
          client.tell({ type: "close", code, reason })
          later(() => server.tell({ type: "close", code, reason }))
        }
      )
      const server: End = new End(
        (data) =>
          later(() => {
            const text = Predicate.isString(data) ? data : ""
            if (client.readyState === states.open) {
              note(Traffic.cases.Heard.make({ host, text }))
              client.tell(message(data))
            } else {
              note(Traffic.cases.Lost.make({ host, text }))
            }
          }),
        (code, reason) => {
          over()
          server.tell({ type: "close", code, reason })
          later(() => client.tell({ type: "close", code, reason }))
        }
      )
      later(() => {
        if (cable.server === undefined || !cable.isIn) {
          note(Traffic.cases.Failed.make({ host, method: "GET", path: url.pathname }))
          client.tell(gone)
          return
        }
        // Only this end is told that its network is down. The server goes on as if someone heard.
        keep = cable.during(() => {
          note(Traffic.cases.Dropped.make({ host }))
          client.tell(gone)
        })
        server.readyState = states.open
        const request = new Request(String.replace(address, /^ws/, "http"), headers === undefined ? {} : { headers })
        void run(
          Effect.map(cable.server.accept(request, server), (isTaken) => {
            if (isTaken) {
              note(Traffic.cases.Connected.make({ host }))
              client.tell({ type: "open" })
            } else {
              over()
              client.tell(gone)
            }
          })
        )
      })
      return client
    })
  })
)

/** The network, and what a program needs to call over it. */
export const layer = (options: { readonly latency?: number } = {}) =>
  Layer.mergeAll(FetchHttpClient.layer.pipe(Layer.provideMerge(layerFetch)), layerSockets).pipe(
    Layer.provideMerge(layerWires(options.latency ?? usual))
  )

type App<E> = Effect.Effect<HttpServerResponse.HttpServerResponse, E, HttpServerRequest.HttpServerRequest | Scope.Scope>

/** A place on the network for a server to listen at, by the name of its machine. */
export const layerServer = (port: number, name = "127.0.0.1"): Layer.Layer<HttpServer.HttpServer, never, Wires> =>
  Layer.effect(
    HttpServer.HttpServer,
    Effect.map(Wires, ({ to }) =>
      HttpServer.make({
        address: NetAddress.inetAddressUnsafe(
          name === "127.0.0.1" ? NetAddress.ipv4Loopback : NetAddress.ipv4Unspecified,
          port
        ),
        serve: <E>(app: App<E>, middleware?: HttpMiddleware.HttpMiddleware) =>
          Effect.gen(function* () {
            const cable = to(`${name}:${port}`)
            const scope = yield* Effect.scope
            const context = yield* Effect.context()
            const answer = HttpEffect.toWebHandlerWith<never, HttpServerRequest.HttpServerRequest | Scope.Scope>(
              context
            )(app, middleware)
            const server: Server = {
              answer: (request) => answer(request),
              accept: Effect.fnUntraced(function* (request, end) {
                const isTaken = yield* Deferred.make<boolean>()
                const socket = Socket.fromWebSocket(Effect.succeed(end), { disableReconnects: true })
                const incoming: HttpServerRequest.HttpServerRequest = Object.create(
                  HttpServerRequest.fromWeb(request),
                  { upgrade: { value: Effect.tap(socket, () => Deferred.succeed(isTaken, true)) } }
                )
                yield* Effect.scoped(app).pipe(
                  Effect.provideService(HttpServerRequest.HttpServerRequest, incoming),
                  // It has answered without a word to the socket.
                  Effect.ensuring(Deferred.succeed(isTaken, false)),
                  Effect.provideContext(context),
                  Effect.forkIn(scope)
                )
                return yield* Deferred.await(isTaken)
              })
            }
            const plugInto = (into: Server | undefined) => Effect.sync(() => void (cable.server = into))
            yield* Effect.acquireRelease(plugInto(server), () => plugInto(undefined))
          })
      })
    )
  )
