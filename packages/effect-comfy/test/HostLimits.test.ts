/**
 * What a host reads from a caller before it knows who that is, and how much
 * from one it knows.
 */
import { assert, layer } from "@effect/vitest"
import { Effect, Redacted, String } from "effect"
import { ComfyError } from "../src/index.ts"
import { FakeComfy } from "../src/testing/index.ts"
import { FakeComfyNode } from "./FakeComfyNode.ts"
import { bearer, openHost } from "./hosts.ts"
import * as RawHttp from "./rawHttp.ts"

const login = `Authorization: ${bearer(FakeComfy.token).authorization}`
const wrong = "Authorization: Bearer wrong"

// The status of an upload of which a tenth is sent, `kib` KiB, and the rest never comes: the host answers without it.
const statusOfUpload = (url: URL, path: string, headers: ReadonlyArray<string>, kib: number, chunked = false) => {
  const sent = String.repeat("a", kib * 1024)
  return Effect.map(
    RawHttp.exchange(
      url,
      [
        `POST ${path} HTTP/1.1`,
        `Host: ${url.host}`,
        chunked ? "Transfer-Encoding: chunked" : `Content-Length: ${sent.length * 10}`,
        ...headers
      ],
      chunked ? `${sent.length.toString(16)}\r\n${sent}\r\n` : sent
    ),
    (response) => RawHttp.statusOf(response)
  )
}

// Whether a call got its answer.
const answered = (response: string) => String.includes(response, '"_tag":"Exit"')

layer(FakeComfyNode, { buildPerTest: true })("A WebSocket the host refuses", (test) => {
  test.effect("is never opened, and a call sent right behind its request never read", () =>
    Effect.gen(function* () {
      const { rpc } = yield* openHost()
      const interrupt = RawHttp.frame(
        '{"_tag":"Request","id":"1","tag":"Interrupt","payload":{"any":true},"headers":[]}'
      )
      const send = (headers: ReadonlyArray<string>) =>
        RawHttp.exchange(rpc, RawHttp.upgrade(rpc, headers), interrupt, (response) => answered(response))
      const interrupts = Effect.flatMap(FakeComfy.Fake, (fake) => fake.posted("/interrupt"))

      for (const headers of [[], [wrong]]) {
        const refused = yield* send(headers)
        assert.strictEqual(RawHttp.statusOf(refused), 401)
        assert.isFalse(answered(refused))
      }
      assert.lengthOf(yield* interrupts, 0)

      assert.strictEqual(RawHttp.statusOf(yield* send([login])), 101)
      assert.lengthOf(yield* interrupts, 1)
    }).pipe(Effect.scoped)
  )
})

const host = (maxBodySize?: "16 KiB") => openHost({ protocol: "http", sessionPath: "/session", maxBodySize })

layer(FakeComfyNode, { buildPerTest: true })("An upload over HTTP", (test) => {
  test.effect.each([
    ["without a token", "/rpc", [], 80, undefined, 401],
    ["without a token, in chunks", "/rpc", [], 80, undefined, 401, true],
    ["with another token", "/rpc", [wrong], 80, undefined, 401],
    ["to log in", "/session", [], 80, undefined, 401],
    ["without a token, past what one with it may send", "/rpc", [], 20, "16 KiB", 401],
    ["with the token, past its limit", "/rpc", [login], 20, "16 KiB", 413],
    ["with the token, past its limit, in chunks", "/rpc", [login], 20, "16 KiB", 413, true]
  ] as const)("%s is refused before it ends", ([, path, headers, kib, limit, status, chunked]) =>
    Effect.gen(function* () {
      const { rpc } = yield* host(limit)
      assert.strictEqual(yield* statusOfUpload(rpc, path, headers, kib, chunked), status)
    }).pipe(Effect.scoped)
  )

  test.effect("that is refused fails its call with the host's status", () =>
    Effect.gen(function* () {
      const { client } = yield* host("16 KiB")
      const upload = (token: Redacted.Redacted, kib: number) =>
        Effect.gen(function* () {
          const comfy = yield* client({ token })
          return yield* comfy("UploadImage", { image: new Uint8Array(kib * 1024), filename: "big.png" })
        })
      const statusOf = (token: Redacted.Redacted, kib: number) =>
        Effect.map(Effect.flip(upload(token, kib)), (error) => {
          assert.instanceOf(error, ComfyError.ComfyRequestError)
          return error.status
        })
      assert.strictEqual(yield* statusOf(FakeComfy.token, 80), 413)
      assert.strictEqual(yield* statusOf(Redacted.make("wrong"), 80), 401)
      assert.strictEqual(yield* statusOf(Redacted.make("wrong"), 1), 401)
      yield* upload(FakeComfy.token, 1)
    }).pipe(Effect.scoped)
  )
})
