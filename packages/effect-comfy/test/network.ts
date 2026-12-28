/**
 * What is between a client and its ComfyUI, for the tests of what goes wrong
 * there: a network that a test cuts and restores in front of the fake ComfyUI
 * (`cuttable`), and a server that only answers what a test has it say
 * (`answering`).
 */
import { Array, Context, Effect, Layer, MutableRef, Predicate, Schedule, Stream, String } from "effect"
import { HttpClient, HttpClientError, type HttpClientRequest, HttpClientResponse } from "effect/http"
import { Socket } from "effect/socket"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyConnection } from "../src/index.ts"

type Request = HttpClientRequest.HttpClientRequest
type Answered = Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>

/** Does `effect` while time passes, for what is tried again a little later. */
export const inTime = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.raceFirst(effect, Effect.forever(TestClock.adjust("100 millis")))

/** What becomes of one request, given what ComfyUI answers when it gets there. */
export interface Route {
  readonly answer: (request: Request, passed: Answered) => Answered
  /** Whether it keeps the request from ComfyUI, or ComfyUI's answer from the client. */
  readonly isCut: boolean
}

const dropped = (request: Request) =>
  Effect.fail(
    new HttpClientError.HttpClientError({
      reason: new HttpClientError.TransportError({ request, description: `connect ECONNREFUSED ${request.url}` })
    })
  )

/** A body that starts with `bytes`, and whose connection is reset before its end. */
const broken = (bytes: Uint8Array) =>
  Stream.toReadableStream(Stream.concat(Stream.make(bytes), Stream.fail("ECONNRESET")))

export const passes: Route = { isCut: false, answer: (_, passed) => passed }

/** As a ComfyUI that isn't there. */
export const refused: Route = { isCut: true, answer: (request) => dropped(request) }

/** Nothing answers, for the reason an HTTP client gives. */
export const failing = (cause: unknown): Route => ({
  isCut: true,
  answer: (request) =>
    Effect.fail(new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request, cause }) }))
})

/** As a ComfyUI that is stopped or deadlocked. */
export const silent: Route = { isCut: true, answer: () => Effect.never }

/** ComfyUI does what is asked, and the connection drops before it answers. */
export const lost: Route = {
  isCut: true,
  answer: (request, passed) => Effect.andThen(passed, dropped(request))
}

/** ComfyUI does what is asked, and the connection drops halfway through its answer. */
export const cutShort: Route = {
  isCut: true,
  answer: (request, passed) =>
    Effect.gen(function* () {
      const { arrayBuffer, headers, status } = yield* passed
      const bytes = new Uint8Array(yield* arrayBuffer)
      const body = broken(bytes.subarray(0, bytes.length / 2))
      return HttpClientResponse.fromWeb(request, new Response(body, { status, headers }))
    })
}

/** A proxy answers with `status`, once it has passed the request on when it `reaches` ComfyUI. */
export const proxyError = (status: number, { reaches = false } = {}): Route => ({
  isCut: true,
  answer: (request, passed) =>
    Effect.andThen(
      Effect.when(passed, Effect.succeed(reaches)),
      Effect.sync(() => HttpClientResponse.fromWeb(request, new Response("proxy error", { status })))
    )
})

/** Something else than ComfyUI is there, and answers with a page. */
export const signInPage: Route = {
  isCut: true,
  answer: (request) => Effect.sync(() => HttpClientResponse.fromWeb(request, new Response("<html>Sign in</html>")))
}

/** ComfyUI answers with `body`, whatever it has. */
export const answers = (body: unknown, status = 200): Route => ({
  isCut: false,
  answer: (request) => Effect.sync(() => HttpClientResponse.fromWeb(request, Response.json(body, { status })))
})

/** ComfyUI answers with a file as `body` gives it, whatever it has. */
export const streams = (body: Stream.Stream<Uint8Array>): Route => ({
  isCut: false,
  answer: (request) =>
    Effect.sync(() => HttpClientResponse.fromWeb(request, new Response(Stream.toReadableStream(body))))
})

/** The client has a bug that this request meets. */
export const dies = (defect: unknown): Route => ({ isCut: true, answer: () => Effect.die(defect) })

/** Holds the request back until `effect` is done. */
export const passesAfter = (effect: Effect.Effect<unknown>): Route => ({
  isCut: false,
  answer: (_, passed) => Effect.andThen(effect, passed)
})

/** Holds ComfyUI's answer back until `effect` is done. */
export const answersAfter = (effect: Effect.Effect<unknown>): Route => ({
  isCut: false,
  answer: (_, passed) => Effect.tap(passed, () => effect)
})

/** Where each request goes, by its method and path. */
export type Router = (request: { readonly method: string; readonly path: string }) => Route
export type Routes = Route | Router

/** `route` for the requests whose path starts with `path`; the others pass. */
export const only =
  (path: string, route: Route): Router =>
  (request) =>
    String.startsWith(request.path, path) ? route : passes

/** `route` for the first request whose path starts with `path`; the others pass. */
export const first = (path: string, route: Route): Router => {
  const isPast = MutableRef.make(false)
  return (request) => (String.startsWith(request.path, path) && !MutableRef.getAndSet(isPast, true) ? route : passes)
}

export interface Network {
  readonly http: Routes
  /** Whether WebSockets open. */
  readonly sockets: boolean
}

export const up: Network = { http: passes, sockets: true }
export const down: Network = { http: refused, sockets: false }

/** `http` behind `routes`, read anew for each request. `onCut` gets the path of each request that is cut. */
export const routed = (
  http: HttpClient.HttpClient,
  routes: () => Routes,
  onCut: (path: string) => void = () => undefined
): HttpClient.HttpClient =>
  HttpClient.make((request) =>
    Effect.suspend(() => {
      const path = new URL(request.url).pathname
      const now = routes()
      const route = Predicate.isFunction(now) ? now({ method: request.method, path }) : now
      if (route.isCut) {
        onCut(path)
      }
      return route.answer(request, http.execute(request))
    })
  )

/** A WebSocket the server refused: closed before it opened. */
export const refusedSocket: Socket.WebSocketLike = {
  readyState: 3,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  close: () => undefined,
  send: () => undefined
}

/**
 * The platform's WebSockets, for a test to break. Those open at `deafen` hear
 * nothing more, and nothing reports them closed, as when a NAT forgets them.
 * Those open at `cut` close, as when a network fails.
 */
export const breakableSockets = Effect.gen(function* () {
  const webSocket = yield* Socket.WebSocketConstructor
  const opened = MutableRef.make<
    ReadonlyArray<{ readonly socket: Socket.WebSocketLike; readonly isDeaf: MutableRef.MutableRef<boolean> }>
  >([])
  const constructor: Socket.WebSocketConstructor["Service"] = (url, options) => {
    const socket = webSocket(url, options)
    const isDeaf = MutableRef.make(false)
    MutableRef.update(opened, (all) => Array.append(all, { socket, isDeaf }))
    const heard = new Map<(event: Socket.WebSocketEvent) => void, (event: Socket.WebSocketEvent) => void>()
    return {
      get readyState() {
        return socket.readyState
      },
      addEventListener: (type, listener, listenerOptions) => {
        const filtered =
          type === "message"
            ? (event: Socket.WebSocketEvent) => {
                if (!MutableRef.get(isDeaf)) {
                  listener(event)
                }
              }
            : listener
        heard.set(listener, filtered)
        socket.addEventListener(type, filtered, listenerOptions)
      },
      removeEventListener: (type, listener) => socket.removeEventListener(type, heard.get(listener) ?? listener),
      close: (code, reason) => socket.close(code, reason),
      send: (data) => socket.send(data)
    }
  }
  return {
    constructor,
    deafen: Effect.sync(() => Array.forEach(MutableRef.get(opened), ({ isDeaf }) => MutableRef.set(isDeaf, true))),
    cut: Effect.sync(() => Array.forEach(MutableRef.get(opened), ({ socket }) => socket.close(4000, "cut")))
  }
})

/**
 * A client of the fake over a network that a test cuts and restores with
 * `reach`, with its connection. `failed` has the path of each request that was
 * cut. The socket tries again every second. It does not probe a silent socket,
 * so those requests are the checks of streams that follow prompts; probes have
 * tests of their own.
 */
export const cuttable = Effect.gen(function* () {
  const network = MutableRef.make(up)
  const failed = MutableRef.make<ReadonlyArray<string>>([])
  const { baseUrl } = yield* ComfyConnection.ComfyConnection
  const http = yield* HttpClient.HttpClient
  const webSocket = yield* Socket.WebSocketConstructor
  const context = yield* Layer.build(
    ComfyClient.layerFromConnection.pipe(
      Layer.provideMerge(ComfyConnection.layer({ baseUrl, reconnect: Schedule.spaced("1 second"), probeAfter: false })),
      Layer.provide(
        Layer.succeed(
          HttpClient.HttpClient,
          routed(
            http,
            () => MutableRef.get(network).http,
            (path) => MutableRef.update(failed, (paths) => Array.append(paths, path))
          )
        )
      ),
      Layer.provide(
        Layer.succeed(Socket.WebSocketConstructor, (url, options) =>
          MutableRef.get(network).sockets ? webSocket(url, options) : refusedSocket
        )
      )
    )
  )
  return {
    comfy: Context.get(context, ComfyClient.ComfyClient),
    connection: Context.get(context, ComfyConnection.ComfyConnection),
    reach: (next: Network) => Effect.sync(() => MutableRef.set(network, next)),
    failed: Effect.sync(() => MutableRef.get(failed))
  }
})

/** A client of the fake whose requests go where `routes` says, and its connection, which is not open yet. */
export const through = Effect.fnUntraced(function* (routes: Routes) {
  const { baseUrl } = yield* ComfyConnection.ComfyConnection
  const http = yield* HttpClient.HttpClient
  const context = yield* Layer.build(
    ComfyClient.layerFromConnection.pipe(
      Layer.provideMerge(ComfyConnection.layer({ baseUrl })),
      Layer.provide(
        Layer.succeed(
          HttpClient.HttpClient,
          routed(http, () => routes)
        )
      )
    )
  )
  return {
    comfy: Context.get(context, ComfyClient.ComfyClient),
    connection: Context.get(context, ComfyConnection.ComfyConnection)
  }
})

/**
 * A client of a server at `http://comfy.test` that answers each request with
 * `answer`, over a network that does `route` with it.
 */
export const answering = (answer: (request: Request) => Response, route: Route = passes) =>
  Effect.map(
    Layer.build(
      ComfyClient.layer({ baseUrl: new URL("http://comfy.test") }).pipe(
        Layer.provide(
          Layer.succeed(
            HttpClient.HttpClient,
            routed(
              HttpClient.make((request) => Effect.sync(() => HttpClientResponse.fromWeb(request, answer(request)))),
              () => route
            )
          )
        ),
        Layer.provide(Layer.succeed(Socket.WebSocketConstructor, () => refusedSocket))
      )
    ),
    (context) => Context.get(context, ComfyClient.ComfyClient)
  )
