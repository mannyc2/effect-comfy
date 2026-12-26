import { assert, layer } from "@effect/vitest"
import { Array, Clock, Effect, Fiber, Layer, Option, Schema, Stream } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { TestClock } from "effect/testing"
import { Samples } from "effect-comfy/testing"
import { ApiWorkflow } from "effect-comfy/workflow"
import { Heard, type Plan } from "../../src/run/Heard.ts"
import type { Moment, Recording } from "../../src/run/Recording.ts"
import { start } from "../../src/run/standIn.ts"

const { decode, load, sample, save } = { load: "4", sample: "3", decode: "8", save: "9" }
const recording: Recording = {
  spans: [
    { node: load, from: 0, to: 2, steps: 0 },
    { node: sample, from: 2, to: 12, steps: 20 },
    { node: decode, from: 12, to: 13, steps: 0 },
    { node: save, from: 13, to: 14, steps: 0 }
  ],
  seconds: 14,
  kept: ["5", "6", "7"]
}

/** What the page hears of a run from this moment on, each with the seconds that had passed. */
const heardFrom = Effect.fnUntraced(function* (from: Moment, rate = 1) {
  const plan: Plan = {
    workflow: yield* Schema.decodeUnknownEffect(ApiWorkflow.Nodes)(Samples.txt2img),
    at: null,
    recording,
    from,
    rate,
    result: save,
    picture: null,
    paint: null,
    fails: null
  }
  const run = yield* start
  const began = yield* Clock.currentTimeMillis
  const fiber = yield* Effect.forkChild(
    Stream.runCollect(
      Stream.mapEffect(run(plan), (event) =>
        Effect.map(Clock.currentTimeMillis, (now) => [(now - began) / 1000, event] as const)
      )
    )
  )
  yield* Effect.repeat(TestClock.adjust("100 millis"), { times: 200 })
  return yield* Fiber.join(fiber)
})

const offline = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) => Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 404 }))))
)
/** When it came to this step, or was through. */
const secondsTo = (all: ReadonlyArray<readonly [seconds: number, event: Heard]>, step: number | "end"): number =>
  Option.getOrThrow(
    Array.findFirst(all, ([seconds, event]) =>
      (step === "end" ? Heard.guards.Succeeded(event) : Heard.guards.Progress(event) && event.value === step)
        ? Option.some(seconds)
        : Option.none()
    )
  )

layer(offline)("the ComfyUI that the page plays", (it) => {
  it.effect("takes as long over each step as the plan says", () =>
    Effect.gen(function* () {
      const all = yield* heardFrom({ over: 0, step: 0 })
      assert.approximately(secondsTo(all, 1), 2.5, 0.3)
      assert.approximately(secondsTo(all, 20), 12, 0.3)
      assert.approximately(secondsTo(all, "end"), 14, 0.3)
    })
  )

  it.effect("goes on from a later moment, with no time for what is before that", () =>
    Effect.gen(function* () {
      const all = yield* heardFrom({ over: 1, step: 10 })
      // The clock of the test goes by tenths of a second, and a few of the steps before that take one.
      const at = secondsTo(all, 10)
      assert.isBelow(at, 1)
      assert.approximately(secondsTo(all, 20) - at, 5, 0.3)
      assert.approximately(secondsTo(all, "end") - at, 7, 0.3)
    })
  )
})
