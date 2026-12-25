import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Layer, Option, Ref, Stream, String, SubscriptionRef } from "effect"
import { HttpClient, HttpClientError } from "effect/http"
import { ComfyClient, ComfyConnection } from "../src/index.ts"
import { IfRunning } from "../src/internal/ifRunning.ts"
import { FakeComfy } from "../src/testing/index.ts"
import { FakeComfyNode, hostThrough } from "./FakeComfyNode.ts"

const workflow = {
  "3": { class_type: "KSampler", inputs: { seed: 1 } },
  "9": { class_type: "SaveImage", inputs: { images: ["3", 0] } }
}

/**
 * A connection to the fake that keeps what is asked of it, with "if running"
 * after what must not start a ComfyUI. The answer to the first prompt sent is
 * lost when `losesAnswer`.
 */
const watched = Effect.fnUntraced(function* (options?: { readonly losesAnswer?: boolean }) {
  const connection = yield* ComfyConnection.ComfyConnection
  const asked = yield* SubscriptionRef.make<ReadonlyArray<string>>([])
  const loses = yield* Ref.make(options?.losesAnswer ?? false)
  const keep = (what: string) =>
    Effect.flatMap(IfRunning, (only) =>
      SubscriptionRef.update(asked, (all) => [...all, only ? `${what} if running` : what])
    )
  const http = HttpClient.transform(connection.http, (answer, request) =>
    Effect.gen(function* () {
      yield* keep(
        `${request.method} ${String.split(String.replace(new URL(request.url).pathname, /^\/api/, ""), "/")[1] ?? ""}`
      )
      const response = yield* answer
      return request.method === "POST" && (yield* Ref.getAndSet(loses, false))
        ? yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, description: "the connection was reset" })
          })
        : response
    })
  )
  const events = Effect.andThen(keep("events"), connection.events)
  return {
    connection: Layer.succeed(ComfyConnection.ComfyConnection, { ...connection, http, events }),
    asked
  }
})

const clientOver = (connection: Layer.Layer<ComfyConnection.ComfyConnection>) =>
  Effect.map(Layer.build(Layer.fresh(ComfyClient.layerFromConnection).pipe(Layer.provide(connection))), (context) =>
    Context.get(context, ComfyClient.ComfyClient)
  )

layer(FakeComfyNode)("what starts a ComfyUI on demand, and what does not", (it) => {
  it.effect(
    "looks for a prompt whose answer was lost only in a ComfyUI that runs, as a new one would run it again",
    () =>
      Effect.gen(function* () {
        const { asked, connection } = yield* watched({ losesAnswer: true })
        const comfy = yield* clientOver(connection)
        yield* comfy("QueuePrompt", { workflow })
        const [first, ...rest] = yield* SubscriptionRef.get(asked)
        assert.strictEqual(first, "POST prompt")
        assert.isAbove(rest.length, 0)
        assert.isTrue(Array.every(rest, (each) => String.endsWith(each, " if running")))
      }).pipe(Effect.scoped)
  )

  it.effect("starts it for whoever begins to follow the queue, and not to read the queue again", () =>
    Effect.gen(function* () {
      const { asked, connection } = yield* watched()
      const comfy = yield* clientOver(connection)
      yield* Effect.forkScoped(Stream.runDrain(comfy("QueueStatus")))
      // It is read again once the socket says that it is connected.
      const first = yield* Stream.runHead(Stream.filter(SubscriptionRef.changes(asked), (all) => all.length > 2))
      assert.deepStrictEqual(Array.take(Option.getOrThrow(first), 3), ["events", "GET queue", "GET queue if running"])
    }).pipe(Effect.scoped)
  )

  it.effect("starts none to follow a prompt that was queued before, nor to stop listening to the log", () =>
    Effect.gen(function* () {
      const { asked, connection } = yield* watched()
      const comfy = yield* clientOver(connection)
      const { promptId } = yield* comfy("QueuePrompt", { workflow })
      yield* SubscriptionRef.set(asked, [])
      yield* Stream.runDrain(comfy("WatchPrompt", { promptId }))
      const following = yield* SubscriptionRef.get(asked)
      assert.isAbove(following.length, 1)
      assert.isTrue(Array.every(following, (each) => String.endsWith(each, " if running")))

      yield* Stream.runHead(comfy("SubscribeLogs", { backlog: true }))
      const log = Array.filter(yield* SubscriptionRef.get(asked), (each) => String.startsWith(each, "PATCH"))
      assert.deepStrictEqual(log, ["PATCH internal", "PATCH internal if running"])
    }).pipe(Effect.scoped)
  )

  it.effect("starts none for a call marked with ComfyClient.ifRunning, here and through a host", () =>
    Effect.gen(function* () {
      const { asked, connection } = yield* watched()
      const here = yield* clientOver(connection)
      const host = yield* Layer.build(hostThrough(connection))
      const remote = yield* Layer.build(
        ComfyClient.layerRemote({
          url: yield* Effect.provideContext(FakeComfy.hostUrl, host),
          token: FakeComfy.token
        })
      )
      for (const comfy of [here, Context.get(remote, ComfyClient.ComfyClient)]) {
        yield* comfy("GetQueue")
        yield* ComfyClient.ifRunning(comfy("GetQueue"))
      }
      assert.deepStrictEqual(yield* SubscriptionRef.get(asked), [
        "GET queue",
        "GET queue if running",
        "GET queue",
        "GET queue if running"
      ])
    }).pipe(Effect.scoped)
  )
})
