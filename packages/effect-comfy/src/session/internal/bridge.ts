/**
 * The add-on's routes. Asking any of them twice does no harm, but for `open`:
 * so a call whose answer was lost is made again until ComfyUI has gone
 * `unreachableAfter` without answering, and a session whose key was lost only
 * runs out.
 */
import { Effect, Option, Record, Redacted, Schedule, Schema } from "effect"
import { Headers, HttpBody, HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http"
import type { ComfyConnection } from "../../ComfyConnection.ts"
import { ComfyRequestError, isTransient } from "../../ComfyError.ts"
import {
  decodeJson,
  drain,
  errorStatus,
  failedAnswer,
  invalidAnswer,
  requestError,
  unreachable
} from "../../internal/http.ts"
import { ifRunning } from "../../internal/ifRunning.ts"
import { BridgeMismatch, BridgeMissing, NotAPicture, SessionEnded, ValueNotHeld } from "../SessionError.ts"
import { protocol, Collected, Descriptions, Opened, Refusal, toValueInfo } from "./wire.ts"

const keyHeader = "x-effect-comfy-key"
const countHeader = "x-effect-comfy-count"

const isRequestError = Schema.is(ComfyRequestError)

type Refusing<E> = Readonly<Record<string, (refusal: (typeof Refusal.Type)["error"]) => E>>
type Failing<E> = BridgeMissing | ComfyRequestError | E | SessionEnded

const decodeRefusal = Schema.decodeUnknownOption(Schema.fromJsonString(Refusal))
const decodeCount = Schema.decodeUnknownEffect(Schema.FiniteFromString)

const notHeld = { unknown_value: () => new ValueNotHeld({ reason: "Released" }) }
const notAPicture = {
  not_a_picture: ({ message }: { readonly message: string }) => new NotAPicture({ reason: message })
}

/** A failure that may pass: nothing answered, or a proxy did. The add-on's own 500 is an error in it, which stays. */
const mayPass = (error: unknown): boolean => isRequestError(error) && isTransient(error) && error.status !== 500

const pictureOf = Effect.fnUntraced(function* (response: HttpClientResponse.HttpClientResponse) {
  const bytes = yield* Effect.catchTag(response.arrayBuffer, "HttpClientError", (error) => requestError(error))
  const count = yield* Effect.mapError(
    decodeCount(Option.getOrUndefined(Headers.get(response.headers, countHeader))),
    () => invalidAnswer(response.status, "it does not say how many pictures there are")
  )
  return { png: new Uint8Array(bytes), count }
})

const isOk = ({ status }: HttpClientResponse.HttpClientResponse): boolean => status >= 200 && status < 300

/** The add-on's routes on the ComfyUI of `connection`. */
export const make = (connection: ComfyConnection["Service"]) => {
  const { unreachableAfter } = connection
  const http = HttpClient.transformResponse(connection.http, (response) =>
    response.pipe(
      // Effect records a request's headers on its span, with these redacted.
      Effect.updateService(Headers.CurrentRedactedNames, (names) => [...names, keyHeader])
    )
  )

  // ComfyUI answers a path it does not have with 404 or 405, as another server
  // at this address would, so it is asked for something it has.
  const missing = (error: ComfyRequestError): Effect.Effect<never, BridgeMissing | ComfyRequestError> =>
    http.get("/api/system_stats").pipe(
      Effect.catchTag("HttpClientError", (failed) => requestError(failed)),
      Effect.tap((response) => drain(response)),
      Effect.flatMap((response) => Effect.fail(isOk(response) ? new BridgeMissing({}) : error))
    )

  const refusalOf = <E>(response: HttpClientResponse.HttpClientResponse, refusing: Refusing<E>) =>
    Effect.flatMap(failedAnswer(response), ({ error, text }): Effect.Effect<never, Failing<E>> =>
      Option.match(decodeRefusal(text), {
        onNone: () => (error.status === 404 || error.status === 405 ? missing(error) : Effect.fail(error)),
        onSome: ({ error: refusal }) =>
          Option.match(Record.get(refusing, refusal.type), {
            onSome: (errorOf) => Effect.fail<Failing<E>>(errorOf(refusal)),
            onNone: () =>
              Effect.fail<Failing<E>>(
                refusal.type === "unknown_session"
                  ? new SessionEnded({})
                  : errorStatus(response.status, refusal.message, { body: text })
              )
          })
      })
    )

  const post = <E = never>(
    path: string,
    body: HttpBody.HttpBody,
    key: Option.Option<Redacted.Redacted>,
    refusing: Refusing<E>
  ): Effect.Effect<HttpClientResponse.HttpClientResponse, Failing<E>> => {
    const request = HttpClientRequest.post(`/api/effect_comfy/${path}`, { body })
    return http
      .execute(
        Option.match(key, {
          onNone: () => request,
          onSome: (secret) => HttpClientRequest.setHeader(request, keyHeader, Redacted.value(secret))
        })
      )
      .pipe(
        Effect.catchTag("HttpClientError", (failed) => requestError(failed)),
        Effect.filterOrElse(
          (response) => isOk(response),
          (response) => refusalOf<E>(response, refusing)
        )
      )
  }

  const again = <A, E>(call: Effect.Effect<A, E>): Effect.Effect<A, E> =>
    Effect.retry(call, {
      while: (error) => mayPass(error),
      schedule: Schedule.max([
        Schedule.jittered(Schedule.min([Schedule.exponential("100 millis"), Schedule.spaced("2 seconds")])),
        Schedule.during(unreachableAfter)
      ])
    })

  // For what is answered at once. Looking at a value and sending a picture take
  // as long as they are large.
  const soon = <A, E>(call: Effect.Effect<A, E>): Effect.Effect<A, ComfyRequestError | E> =>
    Effect.timeoutOrElse(call, { duration: unreachableAfter, orElse: () => Effect.fail(unreachable()) })

  const open = (lease: number) =>
    post("sessions/open", HttpBody.jsonUnsafe({ protocol, lease }), Option.none(), {
      wrong_protocol: (refusal) =>
        new BridgeMismatch({
          version: refusal.version ?? "unknown",
          protocol: refusal.protocol ?? 0,
          needed: protocol
        })
    }).pipe(
      Effect.flatMap((response) => decodeJson(response, Opened)),
      // The routes of a session answer with this, and this one has none yet.
      Effect.catchTag("SessionEnded", (error) => Effect.die(error)),
      (call) => soon(call)
    )

  const session = (key: Redacted.Redacted) => {
    // Only the ComfyUI that opened the session has it, so none is started for it.
    const send = <E = never>(path: string, body: HttpBody.HttpBody, refusing: Refusing<E>) =>
      ifRunning(post(path, body, Option.some(key), refusing))
    const ask = <E = never>(path: string, body: unknown, refusing: Refusing<E>) =>
      send(path, HttpBody.jsonUnsafe(body), refusing)
    const tell = (path: string, body: unknown) => Effect.flatMap(ask(path, body, {}), (response) => drain(response))
    return {
      renew: soon(tell("sessions/renew", {})),
      close: soon(tell("sessions/close", {})),
      collect: (step: string) =>
        ask("steps/collect", { step }, {}).pipe(
          Effect.flatMap((response) => decodeJson(response, Collected)),
          (call) => soon(again(call))
        ),
      release: (held: { readonly values?: ReadonlyArray<string>; readonly steps?: ReadonlyArray<string> }) =>
        soon(again(tell("values/release", held))),
      describe: (value: string) =>
        ask("values/describe", { value }, notHeld).pipe(
          Effect.flatMap((response) => decodeJson(response, Descriptions)),
          Effect.map((described) => toValueInfo(described)),
          (call) => again(call)
        ),
      /** One picture of a value as a PNG, and how many the value has. */
      readPicture: (value: string, index: number) =>
        ask<NotAPicture | ValueNotHeld>("pictures/read", { value, index }, { ...notHeld, ...notAPicture }).pipe(
          Effect.flatMap((response) => pictureOf(response)),
          (call) => again(call)
        ),
      givePicture: (value: string, type: "IMAGE" | "MASK", file: Uint8Array) =>
        send(
          `pictures/give?type=${type}&value=${value}`,
          HttpBody.uint8Array(file, "application/octet-stream"),
          notAPicture
        ).pipe(
          Effect.flatMap((response) => drain(response)),
          (call) => again(call)
        )
    }
  }

  return { open, session }
}

/** The routes of an open session. */
export type Routes = ReturnType<ReturnType<typeof make>["session"]>
