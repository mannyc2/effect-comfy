import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { assert, layer } from "@effect/vitest"
import { Array, Deferred, Effect, Fiber, Layer, Stream } from "effect"
import { HttpBody, HttpClient, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http"
import { TestClock } from "effect/testing"
import * as Net from "../../src/lab/Network.ts"

const near = "gpu-0:8188"
const far = "gpu-1:8188"
const { Plugged, Pulled } = Net.Traffic.cases

layer(Net.layer(), { buildPerTest: true })("Network", (it) => {
  it.effect("tells who begins to listen which cables are out by then, and then each one that moves", () =>
    Effect.gen(function* () {
      const { plug, pull, traffic } = yield* Net.Network
      yield* pull(near)
      yield* pull(far)
      yield* plug(far)
      const noted = yield* Effect.forkChild(Stream.runCollect(Stream.take(traffic, 3)), { startImmediately: true })
      yield* pull(far)
      yield* plug(near)
      assert.deepStrictEqual(
        Array.map(yield* Fiber.join(noted), (each) => each.traffic),
        [Pulled.make({ host: near }), Pulled.make({ host: far }), Plugged.make({ host: near })]
      )
    })
  )

  it.effect("has nothing to tell of a cable that is as someone wants it", () =>
    Effect.gen(function* () {
      const { plug, pull, traffic } = yield* Net.Network
      const noted = yield* Effect.forkChild(Stream.runCollect(Stream.take(traffic, 2)), { startImmediately: true })
      yield* plug(near)
      yield* pull(near)
      yield* pull(near)
      yield* plug(near)
      assert.deepStrictEqual(
        Array.map(yield* Fiber.join(noted), (each) => each.traffic),
        [Pulled.make({ host: near }), Plugged.make({ host: near })]
      )
    })
  )
})

setFlagsFromString("--expose_gc")
const collectGarbage: () => void = runInNewContext("gc")

// Lets 30 ms go by, with garbage collected all along.
const collecting = Effect.repeat(
  Effect.andThen(
    Effect.sync(() => collectGarbage()),
    TestClock.adjust("5 millis")
  ),
  { times: 6 }
)

const post = Effect.flatMap(HttpClient.HttpClient, (client) =>
  client.post("http://127.0.0.1:8188/", { body: HttpBody.jsonUnsafe({ wish: 1 }) })
)

const Server = Net.layerServer(8188).pipe(Layer.provideMerge(Net.layer({ latency: 10 })))

layer(Server, { buildPerTest: true })("A call over the network", (it) => {
  // In Node 22.19, which CI also runs the tests on, a message that was cloned lost its body to this.
  it.effect("arrives whole, and so does its answer, when garbage is collected on the way", () =>
    Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.flatMap(HttpServerRequest.HttpServerRequest, ({ json }) =>
          Effect.map(json, (body) => HttpServerResponse.jsonUnsafe({ heard: body }))
        )
      )
      const answer = yield* Effect.forkChild(
        Effect.flatMap(post, ({ json }) => json),
        { startImmediately: true }
      )
      yield* collecting
      assert.deepStrictEqual(yield* Fiber.join(answer), { heard: { wish: 1 } })
    })
  )

  it.effect("ends at the server too when the caller hangs up, whatever was collected meanwhile", () =>
    Effect.gen(function* () {
      const arrived = yield* Deferred.make<void>()
      const ended = yield* Deferred.make<void>()
      yield* HttpServer.serveEffect(
        Deferred.succeed(arrived, undefined).pipe(
          Effect.andThen(Effect.interruptible(Effect.never)),
          Effect.onInterrupt(() => Deferred.succeed(ended, undefined))
        )
      )
      const call = yield* Effect.forkChild(post, { startImmediately: true })
      yield* collecting
      yield* Deferred.await(arrived)
      yield* Fiber.interrupt(call)
      yield* Deferred.await(ended)
    })
  )
})
