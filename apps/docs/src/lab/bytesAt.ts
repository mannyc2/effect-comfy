import { Effect } from "effect"
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http"
import { DidNotLoad } from "../app/chunk.ts"
import { withLayer } from "../app/withLayer.ts"

/** Gets a file of the site for a lab, which has a network of its own that this is not on. */
export const bytesAt = (href: string): Effect.Effect<Uint8Array, DidNotLoad> =>
  withLayer(
    HttpClient.get(href).pipe(
      Effect.flatMap((response) => HttpClientResponse.filterStatusOk(response)),
      Effect.flatMap((response) => response.arrayBuffer),
      Effect.mapBoth({
        onFailure: (cause) => new DidNotLoad({ cause }),
        onSuccess: (buffer) => new Uint8Array(buffer)
      })
    ),
    FetchHttpClient.layer
  ).pipe(Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch))
