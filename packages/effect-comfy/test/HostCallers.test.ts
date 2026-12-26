/**
 * What becomes of the prompt of a run whose caller leaves the host: it goes on
 * when the caller can find it again. `host/Callers.test.ts` has a host of
 * several ComfyUIs, `runs/Stopping.test.ts` a run in the caller's own process.
 */
import { assert, layer } from "@effect/vitest"
import { Array, Deferred, Effect, Fiber, Queue, Stream } from "effect"
import { Socket } from "effect/socket"
import { TestClock } from "effect/testing"
import { ComfyError, ComfySchema } from "../src/index.ts"
import { FakeComfy } from "../src/testing/index.ts"
import { FakeComfyNode } from "./FakeComfyNode.ts"
import { openHost } from "./hosts.ts"
import { answersAfter, breakableSockets, only, passes, through } from "./network.ts"
import { inBackground, names, posted, postedIds, workflow } from "./runs.ts"

interface Leaving {
  readonly protocol: "websocket" | "http"
  /** What the caller learns of its run, when it did not stop that itself. */
  readonly learns?: ComfyError.ComfyRequestError
  readonly leave: (
    sockets: Effect.Success<typeof breakableSockets>,
    running: Fiber.Fiber<unknown, unknown>
  ) => Effect.Effect<unknown>
}

const unreachable = new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })

const ways = {
  "loses the network": { protocol: "websocket", learns: unreachable, leave: ({ cut }) => cut },
  "hears no more of the host": {
    protocol: "websocket",
    learns: unreachable,
    leave: ({ deafen }) => Effect.andThen(deafen, TestClock.adjust("35 seconds"))
  },
  "stops it": { protocol: "websocket", leave: (_, running) => Fiber.interrupt(running) },
  // Over HTTP a caller that stops looks like one that lost the network.
  "stops it over HTTP": { protocol: "http", leave: (_, running) => Fiber.interrupt(running) }
} satisfies Record<string, Leaving>

const promptId = ComfySchema.PromptId.make("5a0c7e9e-2d41-4f8b-9c3e-7b1d2f6a8e01")

layer(FakeComfyNode, { buildPerTest: true })("A run at a host", (test) => {
  test.effect.each<
    readonly [way: keyof typeof ways, givesId: boolean, when: "it runs" | "it is queued", fate: "goes on" | "ends"]
  >([
    ["loses the network", true, "it runs", "goes on"],
    ["loses the network", false, "it runs", "goes on"],
    ["loses the network", true, "it is queued", "goes on"],
    ["loses the network", false, "it is queued", "ends"],
    ["hears no more of the host", true, "it runs", "goes on"],
    ["stops it", true, "it runs", "ends"],
    ["stops it", false, "it runs", "ends"],
    ["stops it", true, "it is queued", "ends"],
    ["stops it over HTTP", true, "it runs", "goes on"],
    ["stops it over HTTP", false, "it runs", "goes on"],
    ["stops it over HTTP", true, "it is queued", "goes on"],
    ["stops it over HTTP", false, "it is queued", "ends"]
  ])("whose caller %s, having given it an id: %s, once %s: %s", ([way, givesId, when, fate]) =>
    Effect.gen(function* () {
      const { leave, learns, protocol }: Leaving = ways[way]
      const isThere = yield* Deferred.make<void>()
      // ComfyUI queues the prompt, and the host never hears of it.
      const unheard = answersAfter(Effect.andThen(Deferred.succeed(isThere, undefined), Effect.never))
      const { connection } = yield* through(when === "it runs" ? passes : only("/api/prompt", unheard))
      const host = yield* openHost({ protocol }, { connection })
      const sockets = yield* breakableSockets
      const comfy = yield* Effect.provideService(host.client(), Socket.WebSocketConstructor, sockets.constructor)
      const run = comfy("Run", { workflow: workflow("Busy"), promptId: givesId ? promptId : undefined })
      const running = yield* Effect.forkScoped(
        Stream.runForEach(run, (event) =>
          Effect.when(
            Deferred.succeed(isThere, undefined),
            Effect.sync(() => ComfySchema.RunEvent.guards.Started(event))
          )
        )
      )
      yield* Deferred.await(isThere)
      yield* leave(sockets, running)
      if (learns !== undefined) {
        assert.deepStrictEqual(yield* Effect.flip(Fiber.join(running)), learns)
      }

      const [id] = yield* postedIds
      assert.isDefined(id)
      const next = yield* host.client()
      if (fate === "ends") {
        const watched = yield* Effect.flip(Stream.runDrain(next("WatchPrompt", { promptId: id })))
        assert.deepStrictEqual(watched, new ComfyError.RunInterrupted({ promptId: id, nodeId: "3" }))
        return
      }
      const following = yield* inBackground(next("Run", { workflow: workflow("Busy"), promptId: id }))
      const first = yield* Queue.take(following)
      yield* (yield* FakeComfy.Fake).release
      const events = Array.prepend(yield* Queue.collect(following), first)
      assert.strictEqual(names(events).at(-1), "Succeeded")
      assert.deepStrictEqual(yield* postedIds, [id])
      assert.deepStrictEqual(yield* posted("/interrupt"), [])
    }).pipe(Effect.scoped)
  )
})
