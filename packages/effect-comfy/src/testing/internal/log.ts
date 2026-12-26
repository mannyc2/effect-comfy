/** ComfyUI's log, and who hears of it. */
import { Array, Clock, Effect, Layer, Option, Predicate, Record, Ref, String, SubscriptionRef } from "effect"
import { HttpRouter, HttpServerRequest } from "effect/http"
import * as Python from "./python.ts"
import { decodeJson, empty, json, serverError } from "./answers.ts"
import { frame } from "./frames.ts"
import { decodeObject } from "./nodes.ts"
import { sendTo } from "./sockets.ts"
import { FakeState, type LogWrite, type State } from "./state.ts"

const logCapacity = 300

/**
 * What Python's `logging` writes for `logging.info("got prompt")`, colored by
 * ComfyUI's `ColoredFormatter`.
 */
export const gotPrompt = "\u{1b}[32m[INFO]\u{1b}[0m got prompt\n"

// What ComfyUI reads when it has no terminal, as in a container.
const terminalSize = { cols: 80, rows: 24 }

/**
 * ComfyUI writes to its output: `LogInterceptor` keeps the write (in place of
 * the last, when it starts with a carriage return and the last did not end
 * its line), then, as the stream flushes, `TerminalService` sends it to each
 * client id subscribed, unsubscribing those with no socket.
 */
export const writeLog = Effect.fnUntraced(function* (state: State, text: string) {
  const write: LogWrite = { t: Python.isoformat((yield* Clock.currentTimeMillis) * 1000), m: text }
  yield* Ref.update(state.logs, (logs) =>
    Array.takeRight(
      Array.append(
        String.startsWith(text, "\r") && Option.exists(Array.last(logs), (last) => !String.endsWith(last.m, "\n"))
          ? Array.dropRight(logs, 1)
          : logs,
        write
      ),
      logCapacity
    )
  )
  const subscribers = yield* SubscriptionRef.get(state.logSubscribers)
  if (!Array.isReadonlyArrayNonEmpty(subscribers)) {
    return
  }
  const sized = yield* Ref.getAndSet(state.terminalSized, true)
  const sockets = yield* SubscriptionRef.get(state.sockets)
  const gone = Array.filter(
    subscribers,
    (id) => !Array.some(sockets, (socket) => socket.current && socket.clientId === id)
  )
  if (Array.isReadonlyArrayNonEmpty(gone)) {
    yield* SubscriptionRef.update(state.logSubscribers, (ids) => Array.filter(ids, (id) => !Array.contains(gone, id)))
  }
  const message = frame("logs", { entries: [write], size: sized ? null : terminalSize })
  yield* Effect.forEach(
    Array.filter(subscribers, (id) => !Array.contains(gone, id)),
    (id) => sendTo(state, id, message),
    { discard: true }
  )
})

/** The log, and its subscribers. */
export const LogRoutes = Layer.mergeAll(
  HttpRouter.add(
    "GET",
    "/internal/logs/raw",
    Effect.gen(function* () {
      const state = yield* FakeState
      yield* Ref.set(state.terminalSized, true)
      return json({ entries: yield* Ref.get(state.logs), size: terminalSize })
    })
  ),
  HttpRouter.add(
    "PATCH",
    "/internal/logs/subscribe",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const state = yield* FakeState
      const fields = Option.flatMap(yield* Effect.option(decodeJson(yield* Effect.orDie(request.text))), (body) =>
        decodeObject(body)
      )
      const clientId = Option.flatMap(fields, (body) => Record.get(body, "clientId"))
      const enabled = Option.flatMap(fields, (body) => Record.get(body, "enabled"))
      // Python raises on a body that is not JSON or not an object, on a
      // missing key, and on an id a set cannot hold (a list or a dict).
      if (Option.isNone(clientId) || Option.isNone(enabled) || Predicate.isObjectOrArray(clientId.value)) {
        return serverError
      }
      // Only a string names a socket: ComfyUI keeps any other id until it
      // next writes its log, and then drops it.
      if (Predicate.isString(clientId.value)) {
        const id = clientId.value
        const subscribe = Python.truthy(enabled.value)
        yield* SubscriptionRef.update(state.logSubscribers, (ids) =>
          subscribe
            ? Array.contains(ids, id)
              ? ids
              : Array.append(ids, id)
            : Array.filter(ids, (other) => other !== id)
        )
      }
      return empty()
    })
  )
)
