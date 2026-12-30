/**
 * The headers a call carries for the host that answers it (`x-comfy-*`), and
 * how a remote client keeps them apart from its connection's own.
 */
import { Array, Option, Record, Result, String } from "effect"
import { Headers } from "effect/http"

const prefix = "x-comfy-"

/** Names the ComfyUI a call is for (`PoolRouting.withBackend`). */
export const backend = `${prefix}backend`

/** Names the tags that ComfyUI has to have, with commas between (`PoolRouting.withTags`). */
export const tags = `${prefix}tags`

/** A client's headers, by where they are sent. */
export interface Split {
  /** With the WebSocket's upgrade, or with each HTTP request. */
  readonly connection: Headers.Headers
  /** In each call. */
  readonly calls: Headers.Headers
}

/** The `x-comfy-*` headers go into the calls, and the others stay on the connection. */
export const split = (headers: Headers.Headers): Split => {
  const [calls, connection] = Array.partition(Record.toEntries<string, string>(headers), (header) =>
    String.startsWith(header[0], prefix) ? Result.succeed(header) : Result.fail(header)
  )
  return { connection: Headers.fromInput(connection), calls: Headers.fromInput(calls) }
}

/**
 * The headers of a call that sets `own`. The host joins a header that is both
 * on the connection and in a call (`Bearer a, Bearer b`), which it then
 * refuses. So a call's `x-comfy-*` headers replace the client's, and its
 * `authorization`, such as an agent's that an MCP server passes on, is left out
 * when the connection has one.
 */
export const ofCall = ({ calls, connection }: Split, own: Headers.Input): Headers.Headers => {
  const headers = Headers.merge(calls, Headers.fromInput(own))
  return Option.isSome(Headers.get(connection, "authorization")) ? Headers.remove(headers, "authorization") : headers
}
