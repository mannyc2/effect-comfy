/**
 * A ComfyUI, or a host, that nothing answers for: the error says so and no
 * more, as it may be passed on, and the log of whoever called says why.
 */
import { assert, describe, it, layer } from "@effect/vitest"
import { Context, Effect, Formatter, Layer, Option, Redacted, Ref, Stream } from "effect"
import { Headers, HttpClient, type HttpClientError, type HttpClientRequest, HttpClientResponse } from "effect/http"
import { ComfyClient, ComfyError, ComfySchema } from "../src/index.ts"
import { FakeComfy } from "../src/testing/index.ts"
import { refusedAddress, UnreachableComfyHost } from "./FakeComfyNode.ts"
import * as Network from "./network.ts"
import { keepingLog } from "./telemetry.ts"

const unreachable = new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })
const workflow = { path: ComfySchema.WorkflowPath.make("our-secret-project.json") }

describe("A ComfyUI that cannot be reached", () => {
  it.effect.each([
    [
      "Node finds no such host",
      { message: "fetch failed", cause: { message: "getaddrinfo ENOTFOUND gpu.lan", code: "ENOTFOUND" } },
      "ComfyUI could not be reached: fetch failed: getaddrinfo ENOTFOUND gpu.lan"
    ],
    [
      "Node is refused at each address of a host",
      { message: "fetch failed", cause: { message: "", code: "ECONNREFUSED" } },
      "ComfyUI could not be reached: fetch failed: ECONNREFUSED"
    ],
    [
      "Bun is refused, and names the request",
      {
        message: "Unable to connect",
        path: `http://comfy.test/api/userdata/${workflow.path}`,
        code: "ConnectionRefused"
      },
      "ComfyUI could not be reached: Unable to connect"
    ],
    ["the client says nothing", undefined, "ComfyUI could not be reached"]
  ] as const)("is told apart in the log alone: %s", ([, cause, message]) =>
    Effect.gen(function* () {
      const log = keepingLog()
      const comfy = yield* Network.answering(() => new Response(), Network.failing(cause))
      const error = yield* Effect.flip(log.keep(comfy("GetWorkflow", workflow)))
      assert.deepStrictEqual(error, unreachable)
      assert.strictEqual(error.message, "ComfyUI could not be reached")
      assert.lengthOf(log.lines, 1)
      assert.include(log.lines[0], "level=DEBUG")
      assert.include(log.lines[0], Formatter.formatJson(message))
      assert.notInclude(log.lines[0], workflow.path)
    }).pipe(Effect.scoped)
  )
})

type Answer = (
  request: HttpClientRequest.HttpClientRequest
) => Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>

/** A client of a host at an address that holds a login, and whose requests `answer` gets. */
const clientOf = (answer: Answer, options: { readonly token?: Redacted.Redacted } = {}) =>
  Effect.map(
    Layer.build(
      ComfyClient.layerRemoteHttp({ url: "http://me:secret@gpu.lan:8189/rpc", ...options }).pipe(
        Layer.provide(
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) => answer(request))
          )
        )
      )
    ),
    (context) => Context.get(context, ComfyClient.ComfyClient)
  )

const refused = Network.failing({ message: "fetch failed", cause: { message: "", code: "ECONNREFUSED" } })
const nothingListens: Answer = (request) => refused.answer(request, Effect.die("nothing listens"))
const signInPage: Answer = (request) =>
  Effect.sync(() =>
    HttpClientResponse.fromWeb(
      request,
      new Response("<html>Sign in</html>", { headers: { "content-type": "text/html" } })
    )
  )

describe("A host that cannot be reached", () => {
  // Over a WebSocket there is less to say: Node's gives an error that is empty.
  it.effect("is told apart in the log of its client, over HTTP", () =>
    Effect.gen(function* () {
      const log = keepingLog()
      const comfy = yield* clientOf((request) => nothingListens(request), { token: FakeComfy.token })
      assert.deepStrictEqual(yield* Effect.flip(log.keep(comfy("GetQueue"))), unreachable)
      assert.lengthOf(log.lines, 1)
      assert.include(log.lines[0], '"The ComfyUI host could not be reached: fetch failed: ECONNREFUSED"')
    }).pipe(Effect.scoped)
  )

  it.effect.each([
    ["its login", {}, "Basic bWU6c2VjcmV0"],
    ["the token given in its place", { token: Redacted.make("a-token") }, "Bearer a-token"]
  ] as const)("is asked at an address without the login, as `fetch` wants it, and sent %s", ([, options, sent]) =>
    Effect.gen(function* () {
      const asked = yield* Ref.make<ReadonlyArray<readonly [url: string, authorization: Option.Option<string>]>>([])
      const comfy = yield* clientOf(
        (request) =>
          Effect.andThen(
            Ref.update(asked, (all) => [...all, [request.url, Headers.get(request.headers, "authorization")] as const]),
            nothingListens(request)
          ),
        options
      )
      yield* Effect.flip(comfy("GetQueue"))
      assert.deepStrictEqual(yield* Ref.get(asked), [["http://gpu.lan:8189/rpc/", Option.some(sent)]])
    }).pipe(Effect.scoped)
  )
})

describe("A page in place of a host", () => {
  it.effect("is an answer that could not be read, for a call and a stream alike", () =>
    Effect.gen(function* () {
      const comfy = yield* clientOf((request) => signInPage(request))
      const unreadable = new ComfyError.ComfyRequestError({
        reason: new ComfyError.InvalidAnswer({
          status: 200,
          message: "The ComfyUI host's answer could not be read: it is not JSON, and its content-type is text/html"
        })
      })
      assert.deepStrictEqual(yield* Effect.flip(comfy("GetQueue")), unreadable)
      assert.deepStrictEqual(yield* Effect.flip(Stream.runDrain(comfy("QueueStatus"))), unreadable)
    }).pipe(Effect.scoped)
  )
})

layer(UnreachableComfyHost, { buildPerTest: true })("A host whose ComfyUI cannot be reached", (test) => {
  test.effect("tells its callers so, without the address only the host knows", () =>
    Effect.gen(function* () {
      const url = yield* FakeComfy.hostUrl
      const context = yield* Layer.build(ComfyClient.layerRemote({ url, token: FakeComfy.token }))
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      const error = yield* Effect.flip(comfy("ListModels", { folder: "checkpoints" }))
      // Equal to a fresh error, so nothing else crossed the wire.
      assert.deepStrictEqual(error, unreachable)
      assert.notInclude(Formatter.formatJson(error), refusedAddress)
    }).pipe(Effect.scoped)
  )
})
