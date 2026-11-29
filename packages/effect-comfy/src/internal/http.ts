/**
 * ComfyUI's REST API as the handlers call it: requests relative to the
 * server, and every failure a `ComfyRequestError` that keeps the HTTP status,
 * so a caller can tell a missing resource from a server that is down.
 */
import { Context, Effect, Layer, Predicate, type Schema } from "effect"
import {
  HttpBody,
  HttpClient,
  type HttpClientError,
  type HttpClientRequest,
  HttpClientResponse,
  type UrlParams
} from "effect/http"
import { ComfyConnection } from "../ComfyConnection.ts"
import { ComfyRequestError } from "../ComfySchema.ts"

/** A failed request as a `ComfyRequestError`, with the status when ComfyUI answered at all. */
export const requestError = (cause: {
  readonly message: string
  readonly response?: { readonly status: number } | undefined
}): ComfyRequestError => new ComfyRequestError({ message: cause.message, status: cause.response?.status })

/** The request may have reached ComfyUI before the connection failed. */
export const isOutcomeUnknown = (error: HttpClientError.HttpClientError): boolean =>
  Predicate.isTagged(error.reason, "TransportError")

/** ComfyUI answered 404. */
export const isNotFound = (error: ComfyRequestError): boolean => error.status === 404

/** Reads a JSON body; a body of another shape is a `ComfyRequestError` too. */
export const decodeJson = <S extends Schema.Codec<unknown, unknown>>(
  response: HttpClientResponse.HttpClientResponse,
  schema: S
): Effect.Effect<S["Type"], ComfyRequestError> =>
  HttpClientResponse.schemaBodyJson(schema)(response).pipe(
    Effect.mapError((error) => new ComfyRequestError({ message: error.message, status: response.status }))
  )

/** Replaces a failed request with the error its status stands for. */
export const errorByStatus = <E>(
  error: ComfyRequestError,
  errors: Readonly<Partial<Record<number, () => E>>>
): Effect.Effect<never, ComfyRequestError | E> => {
  const make = error.status === undefined ? undefined : errors[error.status]
  return Effect.fail(make === undefined ? error : make())
}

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
    readonly postJson: (path: string, body: unknown) => Effect.Effect<void, ComfyRequestError>
    readonly execute: (
      request: HttpClientRequest.HttpClientRequest
    ) => Effect.Effect<HttpClientResponse.HttpClientResponse, ComfyRequestError>
  }
>()("effect-comfy/internal/ComfyHttp") {}

/** Needs the `ComfyConnection` whose server it calls. */
export const layer: Layer.Layer<ComfyHttp, never, ComfyConnection> = Layer.effect(
  ComfyHttp,
  Effect.gen(function* () {
    const raw = (yield* ComfyConnection).http
    const client = raw.pipe(
      HttpClient.filterStatusOk,
      HttpClient.transformResponse(Effect.mapError((error) => requestError(error)))
    )
    return ComfyHttp.of({
      client,
      raw,
      getJson: (path, schema, urlParams) =>
        Effect.flatMap(client.get(path, { urlParams }), (response) => decodeJson(response, schema)),
      postJson: (path, body) => Effect.asVoid(client.post(path, { body: HttpBody.jsonUnsafe(body) })),
      execute: client.execute
    })
  })
)
