/**
 * One test, many times: a program asks for a picture, and loses its connection
 * a little later each time. ComfyUI's time is a test's, so nobody waits for
 * it. This is what `samples/cut/paint.test.ts` does under vitest.
 */
import { Duration, Effect, Layer, Option, Stream } from "effect"
import { FetchHttpClient } from "effect/http"
import { Socket } from "effect/socket"
import { TestClock } from "effect/testing"
import { FakeComfy } from "effect-comfy/testing"
import { outputs, progress, takes } from "../../../samples/cut/pace.ts"
import { paint } from "../../../samples/cut/paint.ts"
import { over } from "../../../samples/cut/plain.ts"
import { withLayer } from "../../app/withLayer.ts"
import * as Net from "../Network.ts"
import { moments, whole } from "./plan.ts"
import { Tried, type Way } from "./Tried.ts"

const cutOffAfter = (moment: number): FakeComfy.Options => ({
  onPrompt: () =>
    Effect.gen(function* () {
      const { dropSockets } = yield* FakeComfy.Fake
      yield* Effect.forkDetach(Effect.delay(dropSockets, moment))
      return FakeComfy.Outcome.cases.Succeed.make({ takes, progress, outputs })
    })
})

const step = 100
/** What waits for this long hears nothing more. */
const patience = 2 * whole

/**
 * A promise settles in turns that the test clock doesn't know of, so the
 * program gets a few before time goes on.
 */
const skipTime = Effect.andThen(TestClock.adjust(step), Effect.repeat(Effect.yieldNow, { times: 3 }))

/** Whether a program gives one picture, and ComfyUI made one. */
const isGood = <E, R>(program: Effect.Effect<ReadonlyArray<unknown>, E, R>) =>
  Effect.gen(function* () {
    const { submittedWorkflows } = yield* FakeComfy.Fake
    const images = yield* Effect.raceFirst(
      Effect.asSome(program),
      Effect.as(Effect.repeat(skipTime, { times: patience / step }), Option.none())
    )
    const asked = yield* submittedWorkflows
    return Option.exists(images, ({ length }) => length === 1) && asked.length === 1
  })

/** What a page has to give a script that knows only these two. */
const plain = Effect.gen(function* () {
  const fetch = yield* FetchHttpClient.Fetch
  const open = yield* Socket.WebSocketConstructor
  class WebSocket implements Socket.WebSocketLike {
    private readonly socket: Socket.WebSocketLike
    constructor(url: string) {
      this.socket = open(url)
    }
    get readyState() {
      return this.socket.readyState
    }
    addEventListener(...args: Parameters<Socket.WebSocketLike["addEventListener"]>) {
      this.socket.addEventListener(...args)
    }
    removeEventListener(...args: Parameters<Socket.WebSocketLike["removeEventListener"]>) {
      this.socket.removeEventListener(...args)
    }
    send(data: string | Uint8Array<ArrayBuffer>) {
      this.socket.send(data)
    }
    close(code?: number, reason?: string) {
      this.socket.close(code, reason)
    }
  }
  return yield* Effect.promise(over({ fetch, WebSocket }))
})

const test = (way: Way, moment: number) =>
  way === "library"
    ? withLayer(isGood(paint), FakeComfy.layerClientWith(cutOffAfter(moment)))
    : withLayer(
        isGood(plain),
        FakeComfy.layerWith(cutOffAfter(moment)).pipe(
          Layer.provide(Net.layerServer(8188)),
          Layer.provideMerge(Net.layer({ latency: 10 }))
        )
      )

/** Each test as it is over. */
export const run = (way: Way): Stream.Stream<Tried> =>
  Stream.fromIterable(moments).pipe(
    Stream.mapEffect((cut) =>
      withLayer(Effect.scoped(test(way, cut)), TestClock.layer()).pipe(
        // Every test gets a ComfyUI of its own.
        Effect.provideService(Layer.CurrentMemoMap, Layer.makeMemoMapUnsafe()),
        Effect.orDie,
        Effect.timed,
        Effect.map(([took, isDone]) => Tried.make({ cut, isDone, took: Duration.toMillis(took) }))
      )
    )
  )
