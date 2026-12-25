import { Effect } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import { withLayer } from "../app/withLayer.ts"

/** Gets a file of the site for a lab, which has a network of its own that this is not on. */
export const bytesAt = (href: string): Effect.Effect<Uint8Array> =>
  withLayer(
    HttpClient.get(href).pipe(
      Effect.flatMap((response) => response.arrayBuffer),
      Effect.map((buffer) => new Uint8Array(buffer))
    ),
    FetchHttpClient.layer
  ).pipe(Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch), Effect.orDie)
