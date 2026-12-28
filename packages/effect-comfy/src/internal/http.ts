/**
 * ComfyUI's REST API as the handlers call it: requests relative to the
 * server, and every failure a `ComfyRequestError` whose reason tells a server
 * that is down from one that answered with an error. No message names the
 * server's address, so a host can pass them on.
 */
import { Array, Context, Effect, Layer, Match, Option, Predicate, Schema, Stream, String } from "effect"
import {
  Headers,
  HttpBody,
  HttpClient,
  type HttpClientError,
  HttpClientRequest,
  type HttpClientResponse,
  UrlParams
} from "effect/http"
import { ComfyConnection } from "../ComfyConnection.ts"
import { ComfyRequestError, ComfyUnreachable, ErrorStatus, InvalidAnswer, isTransient } from "../ComfyError.ts"
import { PythonJson } from "./pythonJson.ts"

// A URL drops these parts of its path and moves up for `..`, percent-encoded
// or not, so `/object_info/..` would ask for `/`.
const relativePart = /^\.{0,2}$/u

/**
 * Text as one part of a URL path. A lone surrogate, which no file or class
 * name can hold, becomes U+FFFD, and so does a name that is empty, `.` or
 * `..`, which would lead to another path, so ComfyUI answers that it has no
 * such thing.
 */
export const pathPart = (text: string): string =>
  // oxlint-disable-next-line no-restricted-globals -- the one place that encodes, after the lone surrogates are gone
  encodeURIComponent(relativePart.test(text) ? "\uFFFD" : String.toWellFormed(text))

/** Nothing answered. */
export const unreachable = (): ComfyRequestError => new ComfyRequestError({ reason: new ComfyUnreachable({}) })

/**
 * ComfyUI answered with `status`; `message` says what that means for the
 * call, `body` is what ComfyUI said, when it said anything, and `retryAfterMs`
 * how long a host asks the caller to wait.
 */
export const errorStatus = (
  status: number,
  message: string,
  { body = "", retryAfterMs }: { readonly body?: string | undefined; readonly retryAfterMs?: number | undefined } = {}
): ComfyRequestError =>
  new ComfyRequestError({
    reason: new ErrorStatus({
      status,
      message,
      ...(body === "" ? {} : { body }),
      ...(retryAfterMs === undefined ? {} : { retryAfterMs })
    })
  })

/**
 * Whether an `ErrorStatus` keeps the text ComfyUI answered with. `ComfyHost`
 * turns it off: an error answer can name ComfyUI's address (a proxy's error
 * page, say), and the host's callers must not learn it.
 */
export const KeepErrorBodies = Context.Reference<boolean>("effect-comfy/internal/KeepErrorBodies", {
  defaultValue: () => true
})

/** The most characters of an error answer an `ErrorStatus` keeps. */
export const maxErrorBody = 4096

/**
 * What ComfyUI said, as an error may keep it: cut to `maxErrorBody` without
 * leaving half of a surrogate pair at the end, or nothing when
 * `KeepErrorBodies` is off.
 */
export const keptText = (text: string): Effect.Effect<string | undefined> =>
  Effect.map(KeepErrorBodies, (keep) => (keep ? String.toWellFormed(String.slice(text, 0, maxErrorBody)) : undefined))

/**
 * The whole text of an error answer, and the error it makes. A body that
 * cannot be read is no text. The body is read even when the error does not
 * keep it, so the connection is not left holding it.
 */
export const failedAnswer = Effect.fnUntraced(function* (response: HttpClientResponse.HttpClientResponse) {
  const text = Option.getOrElse(yield* Effect.option(response.text), () => "")
  return {
    text,
    error: errorStatus(response.status, `ComfyUI answered with status ${response.status}`, {
      body: yield* keptText(text)
    })
  }
})

/** `who` answered with `status`, but the body could not be read. */
export const invalidAnswer = (status: number, problem: string, who = "ComfyUI"): ComfyRequestError =>
  new ComfyRequestError({
    reason: new InvalidAnswer({ status, message: `${who}'s answer could not be read: ${problem}` })
  })

// What an error says, then what each error behind it says: `fetch failed`, then
// `getaddrinfo ENOTFOUND gpu.lan`. Node gives a refused port a code and no
// message.
const messagesOf = (error: unknown): ReadonlyArray<string> => {
  if (!Predicate.isObject(error)) {
    return []
  }
  const said = Array.findFirst(
    [error["message"], error["code"]],
    (text): text is string => Predicate.isString(text) && text !== ""
  )
  return [...Option.toArray(said), ...messagesOf(error["cause"])]
}

/**
 * Nothing answered, when `cause` is why: no such host, a refused port, a bad
 * certificate. That goes in the log alone, as the error may pass through a host
 * to its callers, and the cause can name the address `who` is at. Only its
 * messages do: Bun's errors hold the request's URL too, which can name a saved
 * workflow.
 */
export const noAnswer = (who: string, cause: unknown): Effect.Effect<never, ComfyRequestError> =>
  Effect.andThen(
    Effect.logDebug(Array.join([`${who} could not be reached`, ...messagesOf(cause)], ": ")),
    Effect.fail(unreachable())
  )

/**
 * A failed request as a `ComfyRequestError`. The messages are written here
 * rather than taken from the `HttpClientError`, whose messages hold the URL.
 * An answer that breaks off is one that never came: the caller may ask again,
 * or look at what became of what it asked for. A request this client could not
 * encode or address is a bug, so a defect.
 */
export const requestError = (error: HttpClientError.HttpClientError): Effect.Effect<never, ComfyRequestError> =>
  Match.valueTags(error.reason, {
    TransportError: ({ cause }) => noAnswer("ComfyUI", cause),
    // Effect's reason for a body that could not be read to its end. What the
    // body says is read by `decodeJson`, which has failures of its own.
    DecodeError: ({ cause }) => noAnswer("ComfyUI", cause),
    StatusCodeError: ({ response }) => Effect.flatMap(failedAnswer(response), (failed) => Effect.fail(failed.error)),
    EmptyBodyError: ({ response }) => Effect.fail(invalidAnswer(response.status, "it is empty")),
    EncodeError: () => Effect.die(error),
    InvalidUrlError: () => Effect.die(error)
  })

/** ComfyUI answered 404. */
export const isNotFound = (error: ComfyRequestError): boolean => error.status === 404

export { isTransient }

/**
 * Reads an answer whose body says nothing, so the connection is free for the
 * next request, without buffering it. A body that breaks off changes nothing:
 * ComfyUI has done what was asked.
 */
export const drain = (response: HttpClientResponse.HttpClientResponse): Effect.Effect<void> =>
  Effect.ignore(Stream.runDrain(response.stream))

const parseJson = Schema.decodeEffect(PythonJson)

/**
 * What came in place of JSON, by the kind of file it says it is: a proxy's
 * sign-in page is `text/html`. Its text is left out, as it can name ComfyUI's
 * address.
 */
export const notJson = (response: HttpClientResponse.HttpClientResponse): string =>
  Option.match(Headers.get(response.headers, "content-type"), {
    onNone: () => "it is not JSON",
    onSome: (type) => `it is not JSON, and its content-type is ${type}`
  })

/** Reads a JSON body. One that is not JSON, or has another shape, is an `InvalidAnswer`. */
export const decodeJson = Effect.fnUntraced(function* <S extends Schema.Codec<unknown, unknown>>(
  response: HttpClientResponse.HttpClientResponse,
  schema: S
): Effect.fn.Return<S["Type"], ComfyRequestError> {
  const unreadable = (problem: string) => invalidAnswer(response.status, problem)
  const text = yield* Effect.catchTag(response.text, "HttpClientError", (error) => requestError(error))
  if (text === "") {
    return yield* unreadable("it is empty")
  }
  const json = yield* Effect.mapError(parseJson(text), () => unreadable(notJson(response)))
  return yield* Effect.mapError(Schema.decodeUnknownEffect(schema)(json), (error) => unreadable(error.message))
})

/** Replaces a failed request with the error its status stands for. */
export const errorByStatus = <E>(
  error: ComfyRequestError,
  errors: Readonly<Partial<Record<number, () => E>>>
): Effect.Effect<never, ComfyRequestError | E> => {
  const make = error.status === undefined ? undefined : errors[error.status]
  return Effect.fail(make === undefined ? error : make())
}

/**
 * `raw` as `ComfyHttp`'s `client`: it succeeds only with a 2xx answer, and
 * fails with a `ComfyRequestError`.
 */
export const statusOkClient = (raw: HttpClient.HttpClient): HttpClient.HttpClient.With<ComfyRequestError> =>
  raw.pipe(
    HttpClient.filterStatusOk,
    HttpClient.transformResponse((response) => response.pipe(Effect.catch((error) => requestError(error))))
  )

/** ComfyUI's REST API. */
export class ComfyHttp extends Context.Service<
  ComfyHttp,
  {
    /** Succeeds only with a 2xx answer. */
    readonly client: HttpClient.HttpClient.With<ComfyRequestError>
    /** The connection's own client, for a call that reads the body of a failed answer. */
    readonly raw: HttpClient.HttpClient
    readonly getJson: <S extends Schema.Codec<unknown, unknown>>(
      path: string,
      schema: S,
      urlParams?: UrlParams.Input
    ) => Effect.Effect<S["Type"], ComfyRequestError>
    /**
     * Sends a request whose answer says nothing but its status. The body is
     * read anyway, so the connection is free for the next request rather than
     * held until the response is garbage collected.
     */
    readonly send: (request: HttpClientRequest.HttpClientRequest) => Effect.Effect<void, ComfyRequestError>
    readonly postJson: (path: string, body: unknown) => Effect.Effect<void, ComfyRequestError>
  }
>()("effect-comfy/internal/ComfyHttp") {}

// The query parameters that hold a user's file names, tags or searches: those
// of `GET /api/view`, then those of `GET /api/assets` and `GET /api/tags` (the
// cursor of a listing by name holds a name). Effect's HTTP client records each
// request's URL on its span, with these redacted.
const privateParams = ["filename", "subfolder", "name_contains", "tags_all", "tags_any", "tags_none", "after", "prefix"]

// A saved workflow or an asset's content hash is named in the path, which a
// span cannot redact, so these requests make no HTTP client span.
const hasPrivatePath = (request: HttpClientRequest.HttpClientRequest): boolean =>
  String.includes(request.url, "/userdata/") || String.includes(request.url, "/api/assets/hash/")

// The requests' spans, under the handlers' own, leave out what is the user's.
const withoutPrivateParams = <E, R>(client: HttpClient.HttpClient.With<E, R>): HttpClient.HttpClient.With<E, R> =>
  HttpClient.transform(client, (response) =>
    response.pipe(
      Effect.updateService(UrlParams.CurrentRedactedNames, (names) => [...names, ...privateParams]),
      Effect.updateService(
        HttpClient.TracerDisabledWhen,
        (disabled) => (request) => disabled(request) || hasPrivatePath(request)
      )
    )
  )

/** Needs the `ComfyConnection` whose server it calls. */
export const layer: Layer.Layer<ComfyHttp, never, ComfyConnection> = Layer.effect(
  ComfyHttp,
  Effect.gen(function* () {
    const raw = withoutPrivateParams((yield* ComfyConnection).http)
    const client = statusOkClient(raw)
    const send = (request: HttpClientRequest.HttpClientRequest) =>
      Effect.flatMap(client.execute(request), (response) => drain(response))
    return ComfyHttp.of({
      client,
      raw,
      getJson: (path, schema, urlParams) =>
        Effect.flatMap(client.get(path, { urlParams }), (response) => decodeJson(response, schema)),
      send,
      postJson: (path, body) => send(HttpClientRequest.post(path, { body: HttpBody.jsonUnsafe(body) }))
    })
  })
)
