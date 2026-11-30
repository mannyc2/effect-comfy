/**
 * Enough of Chrome's DevTools protocol to open a page and run JavaScript in
 * it: `PUT /json/new` makes a page, the page's WebSocket takes commands such
 * as `Runtime.evaluate`, and `GET /json/close/{id}` closes it.
 *
 * Each command carries an id; the answer with that id completes the
 * `Deferred` its caller waits on. One fiber per page reads the socket, and a
 * socket that closes fails every command still waiting.
 */
import { Context, Deferred, Duration, Effect, HashMap, Layer, Option, Ref, Schema, type Scope, String } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { Socket } from "effect/socket"

export class DevToolsError extends Schema.TaggedError<DevToolsError, { readonly brand: unique symbol }>()(
  "DevToolsError",
  {
    /** The command, or the step, that failed. */
    method: Schema.String,
    message: Schema.String
  }
) {}

/** A page, and the commands it takes. */
export interface Page {
  /** Sends a command and waits for its result. */
  readonly send: (method: string, params?: Readonly<Record<string, unknown>>) => Effect.Effect<unknown, DevToolsError>
  /**
   * Runs `expression` in the page, awaiting the promise it returns, and
   * decodes its value. A JavaScript exception fails with its message.
   */
  readonly evaluate: <A>(expression: string, schema: Schema.Decoder<A>) => Effect.Effect<A, DevToolsError>
}

export class DevTools extends Context.Service<
  DevTools,
  {
    /** The browser's version (`Chrome/159.0.8154.34`). */
    readonly browser: string
    /** Opens `url` in a new page, closed with the scope. */
    readonly open: (url: URL) => Effect.Effect<Page, DevToolsError, Scope.Scope>
  }
>()("scripts/fixtures/DevTools") {}

const Version = Schema.Struct({ Browser: Schema.String })
const Target = Schema.Struct({ id: Schema.String, webSocketDebuggerUrl: Schema.String })

// Answers carry the id of their command; events carry a method and no id.
const Incoming = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.optional(Schema.Int),
    result: Schema.optional(Schema.Unknown),
    error: Schema.optional(Schema.Struct({ code: Schema.Int, message: Schema.String }))
  })
)
type Incoming = typeof Incoming.Type

const Outgoing = Schema.fromJsonString(
  Schema.Struct({ id: Schema.Int, method: Schema.String, params: Schema.Record(Schema.String, Schema.Unknown) })
)

const Evaluated = Schema.Struct({
  result: Schema.Struct({ type: Schema.String, value: Schema.optional(Schema.Unknown) }),
  exceptionDetails: Schema.optional(
    Schema.Struct({
      text: Schema.String,
      exception: Schema.optional(Schema.Struct({ description: Schema.optional(Schema.String) }))
    })
  )
})

const decodeIncoming = Schema.decodeUnknownOption(Incoming)
const encodeOutgoing = Schema.encodeEffect(Outgoing)
const decodeEvaluated = Schema.decodeUnknownEffect(Evaluated)

// Long enough for the editor to load and convert the largest template.
const commandTimeout = Duration.minutes(2)

const failed = (method: string, error: { readonly message: string }) =>
  new DevToolsError({ method, message: error.message })

const trimSlash = String.replace(/\/+$/, "")

/**
 * DevTools at `endpoint` (`http://127.0.0.1:9222`). Pages it opens connect
 * with the `Socket.WebSocketConstructor` the layer is given.
 */
export const layer = (
  endpoint: URL
): Layer.Layer<DevTools, DevToolsError, HttpClient.HttpClient | Socket.WebSocketConstructor> =>
  Layer.effect(
    DevTools,
    Effect.gen(function* () {
      const http = HttpClient.mapRequest(
        HttpClient.filterStatusOk(yield* HttpClient.HttpClient),
        HttpClientRequest.prependUrl(trimSlash(endpoint.href))
      )
      const constructor = yield* Socket.WebSocketConstructor
      const version = yield* http.get("/json/version").pipe(
        Effect.flatMap((response) => HttpClientResponse.schemaBodyJson(Version)(response)),
        Effect.mapError((error) => failed("/json/version", error))
      )

      const connect = Effect.fnUntraced(function* (webSocketUrl: string) {
        const socket = yield* Effect.provideService(
          Socket.makeWebSocket(webSocketUrl),
          Socket.WebSocketConstructor,
          constructor
        )
        const writer = yield* socket.writer
        const reader = yield* Effect.mapError(socket.reader, (error) => failed("connect", error))
        const ids = yield* Ref.make(0)
        const waiting = yield* Ref.make(HashMap.empty<number, Deferred.Deferred<Incoming, DevToolsError>>())

        const answer = (message: Incoming) =>
          Effect.gen(function* () {
            const id = message.id
            if (id === undefined) {
              return
            }
            const deferred = yield* Ref.modify(waiting, (all) => [HashMap.get(all, id), HashMap.remove(all, id)])
            if (Option.isSome(deferred)) {
              yield* Deferred.succeed(deferred.value, message)
            }
          })

        const failWaiting = (message: string) =>
          Effect.flatMap(Ref.getAndSet(waiting, HashMap.empty()), (all) =>
            Effect.forEach(
              HashMap.values(all),
              (deferred) => Deferred.fail(deferred, new DevToolsError({ method: "socket", message })),
              { discard: true }
            )
          )

        // Reads until the socket closes, then fails whatever still waits.
        yield* Effect.forever(
          Effect.flatMap(reader.pull, (frames) =>
            Effect.forEach(
              frames,
              (frame) =>
                Option.match(decodeIncoming(frame), {
                  onNone: () => Effect.void,
                  onSome: (message) => answer(message)
                }),
              { discard: true }
            )
          )
        ).pipe(
          Effect.catch((error) => failWaiting(error.message)),
          Effect.forkScoped
        )

        const send = Effect.fnUntraced(function* (method: string, params: Readonly<Record<string, unknown>> = {}) {
          const id = yield* Ref.updateAndGet(ids, (n) => n + 1)
          const deferred = yield* Deferred.make<Incoming, DevToolsError>()
          yield* Ref.update(waiting, (all) => HashMap.set(all, id, deferred))
          const text = yield* Effect.mapError(encodeOutgoing({ id, method, params }), (error) => failed(method, error))
          yield* Effect.mapError(writer.write(text), (error) => failed(method, error))
          const message = yield* Deferred.await(deferred).pipe(
            Effect.timeoutOrElse({
              duration: commandTimeout,
              orElse: () => Effect.fail(new DevToolsError({ method, message: "no answer" }))
            }),
            Effect.ensuring(Ref.update(waiting, (all) => HashMap.remove(all, id)))
          )
          if (message.error !== undefined) {
            return yield* new DevToolsError({ method, message: message.error.message })
          }
          return message.result
        })

        const evaluate = <A>(expression: string, schema: Schema.Decoder<A>) =>
          Effect.gen(function* () {
            const raw = yield* send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })
            const evaluated = yield* Effect.mapError(decodeEvaluated(raw), (error) => failed("Runtime.evaluate", error))
            const exception = evaluated.exceptionDetails
            if (exception !== undefined) {
              return yield* new DevToolsError({
                method: "Runtime.evaluate",
                message: exception.exception?.description ?? exception.text
              })
            }
            return yield* Effect.mapError(Schema.decodeUnknownEffect(schema)(evaluated.result.value), (error) =>
              failed("Runtime.evaluate", error)
            )
          })

        const page: Page = { send, evaluate }
        return page
      })

      const open = Effect.fnUntraced(function* (url: URL) {
        const target = yield* Effect.acquireRelease(
          http.put(`/json/new?${url.href}`).pipe(
            Effect.flatMap((response) => HttpClientResponse.schemaBodyJson(Target)(response)),
            Effect.mapError((error) => failed("/json/new", error))
          ),
          (opened) =>
            http
              .get(`/json/close/${opened.id}`)
              .pipe(Effect.catch((error) => Effect.logWarning(`Could not close page ${opened.id}`, error)))
        )
        return yield* connect(target.webSocketDebuggerUrl)
      })

      return DevTools.of({ browser: version.Browser, open })
    })
  )
