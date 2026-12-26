/**
 * Requests as bytes on a TCP connection, for what no HTTP client sends: a body
 * that never ends, or a message behind a WebSocket upgrade that is not yet
 * answered.
 */
import { NodeSocket } from "@effect/platform-node"
import { Array, Effect, Option, String } from "effect"
import { Socket } from "effect/socket"

/**
 * Sends `head`, a request line and its headers, to `url`'s host, then `body`
 * without waiting for it to be written, and gives what the server sends until
 * `enough` holds of it or the server closes the connection.
 */
export const exchange = Effect.fnUntraced(function* (
  url: URL,
  head: ReadonlyArray<string>,
  body: string | Uint8Array,
  enough: (response: string) => boolean = (response) => String.includes(response, "\r\n")
) {
  const socket = yield* NodeSocket.makeNet({ host: url.hostname, port: Number(url.port) })
  const writer = yield* socket.writer
  const pull = yield* Socket.readerBytes(socket)
  yield* writer.write(Array.join([...head, "", ""], "\r\n"))
  // A server that answers early may close the connection before all of `body` is written.
  yield* Effect.forkScoped(Effect.option(writer.write(body)))
  const decoder = new TextDecoder()
  let response = ""
  let open = true
  while (open && !enough(response)) {
    const chunks = yield* Effect.option(pull)
    open = Option.isSome(chunks)
    for (const chunk of Option.getOrElse(chunks, () => [])) {
      response += decoder.decode(chunk, { stream: true })
    }
  }
  return response
}, Effect.scoped)

/** The status in a response's first line. */
export const statusOf = (response: string) => Number(String.split(response, " ")[1])

/** A request for `url` as a WebSocket. */
export const upgrade = (url: URL, headers: ReadonlyArray<string> = []) => [
  `GET ${url.pathname} HTTP/1.1`,
  `Host: ${url.host}`,
  "Connection: Upgrade",
  "Upgrade: websocket",
  "Sec-WebSocket-Version: 13",
  "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
  ...headers
]

/**
 * A WebSocket text frame from a client, holding `text`, shorter than 126 bytes,
 * masked with a key of zeros, as RFC 6455 has a client send one.
 */
export const frame = (text: string) => {
  const payload = new TextEncoder().encode(text)
  return new Uint8Array([0x81, 128 + payload.length, 0, 0, 0, 0, ...payload])
}
