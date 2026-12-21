import { assert, describe, it } from "@effect/vitest"
import { Scheduler } from "effect"
import type { Socket } from "effect/socket"
import * as MemorySocket from "../../src/testing/internal/memorySocket.ts"

// A connected pair whose deliveries wait for `flush`.
const connected = () => {
  const dispatcher = new Scheduler.MixedScheduler().makeDispatcher()
  const [client, server] = MemorySocket.pair(dispatcher)
  return { client, server, flush: () => dispatcher.flush() }
}

// What reaches an end: each event's type, with a message's data or a close's code and reason.
const heard = (socket: Socket.WebSocketLike) => {
  const events: Array<unknown> = []
  const listen = (type: "message" | "close") =>
    socket.addEventListener(type, (event) =>
      events.push(type === "message" ? ["message", event.data] : ["close", event.code, event.reason])
    )
  listen("message")
  listen("close")
  return events
}

describe("memorySocket", () => {
  it("delivers what one end sends to the other later, in order, and never during send", () => {
    const { client, server, flush } = connected()
    const events = heard(server)
    const bytes = new Uint8Array([1, 2, 3])
    client.send("first")
    client.send(bytes)
    assert.deepStrictEqual(events, [])
    // A binary message arrives as an ArrayBuffer of its own: changing what was
    // sent afterwards changes nothing.
    bytes[0] = 9
    flush()
    assert.deepStrictEqual(events, [
      ["message", "first"],
      ["message", new Uint8Array([1, 2, 3]).buffer]
    ])
    assert.strictEqual(server.readyState, 1)
  })

  it("holds what reaches an end until something listens for its messages", () => {
    const { client, server, flush } = connected()
    client.send("hello")
    flush()
    const events = heard(server)
    assert.deepStrictEqual(events, [])
    flush()
    assert.deepStrictEqual(events, [["message", "hello"]])
  })

  it("tells an end that listens only for the close of it, past the messages it no longer listens for", () => {
    const { client, server, flush } = connected()
    const closes: Array<unknown> = []
    server.addEventListener("close", (event) => closes.push(event.code))
    client.send("unheard")
    flush()
    assert.deepStrictEqual(closes, [])
    client.close(1000)
    flush()
    assert.deepStrictEqual(closes, [1000])
    assert.strictEqual(server.readyState, 3)
  })

  it("closes both ends, each hearing the close after the messages sent before it", () => {
    const { client, server, flush } = connected()
    const atServer = heard(server)
    const atClient = heard(client)
    server.send("status")
    client.send("last")
    client.close(4000, "bye")
    assert.deepStrictEqual([client.readyState, server.readyState], [2, 2])
    // A closing end sends nothing more.
    client.send("too late")
    server.send("too late")
    // Closing again changes nothing.
    server.close(1001)
    flush()
    assert.deepStrictEqual(atServer, [
      ["message", "last"],
      ["close", 4000, "bye"]
    ])
    assert.deepStrictEqual(atClient, [
      ["message", "status"],
      ["close", 4000, "bye"]
    ])
    assert.deepStrictEqual([client.readyState, server.readyState], [3, 3])
  })

  it("closes with 1005, no status, when no code is given", () => {
    const { client, server, flush } = connected()
    const events = heard(server)
    client.close()
    flush()
    assert.deepStrictEqual(events, [["close", 1005, ""]])
  })

  it("calls a listener added once only once, and a removed one never", () => {
    const { client, server, flush } = connected()
    const once: Array<unknown> = []
    const removed: Array<unknown> = []
    const kept = heard(server)
    const forget = (event: Socket.WebSocketEvent) => removed.push(event.data)
    server.addEventListener("message", (event) => once.push(event.data), { once: true })
    // oxlint-disable-next-line effect-comfy/no-point-free -- removeEventListener finds a listener by identity, so both calls take the same function
    server.addEventListener("message", forget)
    // oxlint-disable-next-line effect-comfy/no-point-free -- removeEventListener finds a listener by identity, so both calls take the same function
    server.removeEventListener("message", forget)
    client.send("a")
    client.send("b")
    flush()
    assert.deepStrictEqual(once, ["a"])
    assert.deepStrictEqual(removed, [])
    assert.deepStrictEqual(kept, [
      ["message", "a"],
      ["message", "b"]
    ])
  })
})
