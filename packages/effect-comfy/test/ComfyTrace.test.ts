/**
 * `ComfyTrace.run` over hand-made runs, timed with `TestClock`, and over
 * runs of the fake ComfyUI through the client.
 */
import { assert, describe, it, layer } from "@effect/vitest"
import {
  Array,
  Cause,
  type Duration,
  Effect,
  Exit,
  Fiber,
  Option,
  Predicate,
  Queue,
  Record,
  References,
  Stream,
  String,
  Tracer
} from "effect"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyError, ComfySchema, ComfyTrace, PromptState } from "../src/index.ts"
import { FakeComfy, Samples } from "../src/testing/index.ts"
import { promptId, reported, turn } from "./reported.ts"
import { recording } from "./telemetry.ts"

const { RunEvent } = ComfySchema

const workflow = {
  "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "a.safetensors" } },
  "3": { class_type: "KSampler", inputs: { model: ["4", 0], seed: 1 } },
  "9": { class_type: "SaveImage", inputs: { images: ["3", 0], filename_prefix: "secret" } }
}

// "8" starts a loop over "3".
const looped = {
  "1": { class_type: "ApiNode", inputs: {} },
  "2": { class_type: "ApiNode", inputs: {} },
  "3": { class_type: "KSampler", inputs: {} },
  "8": { class_type: "StartLoop", inputs: {} }
}

// Each event after the time before it has passed.
const timed = <E = never>(
  events: ReadonlyArray<readonly [after: Duration.Input, event: ComfySchema.RunEvent]>,
  ending: Stream.Stream<never, E> = Stream.empty
): Stream.Stream<ComfySchema.RunEvent, E> =>
  Stream.concat(
    Stream.mapEffect(Stream.fromIterable(events), ([after, event]) => Effect.as(TestClock.adjust(after), event)),
    ending
  )

const named = (spans: ReadonlyArray<Tracer.NativeSpan>, name: string): Tracer.NativeSpan =>
  Array.findFirst(spans, (span) => span.name === name).pipe(Option.getOrElse(() => assert.fail(`no ${name} span`)))

const comfySpans = (spans: ReadonlyArray<Tracer.NativeSpan>) =>
  Array.filter(spans, (span) => String.startsWith(span.name, "comfy."))

const parentOf = (span: Tracer.NativeSpan): string | undefined =>
  Option.getOrUndefined(Option.map(span.parent, (parent) => parent.spanId))

const ended = (span: Tracer.NativeSpan) => {
  const { status } = span
  return Predicate.isTagged(status, "Ended") ? status : assert.fail(`${span.name} has not ended`)
}

const millis = (span: Tracer.NativeSpan): number => {
  const { endTime, startTime } = ended(span)
  return Number(endTime - startTime) / 1_000_000
}

const startedAt = (span: Tracer.NativeSpan): number => Number(span.status.startTime) / 1_000_000

const attributes = (span: Tracer.NativeSpan) => Record.fromEntries(span.attributes)

const failureOf = (span: Tracer.NativeSpan): unknown => {
  const { exit } = ended(span)
  return Exit.isFailure(exit) ? Cause.squash(exit.cause) : assert.fail(`${span.name} ended without a failure`)
}

type TimedEvents = ReadonlyArray<readonly [at: number, event: ComfySchema.RunEvent]>

// Each event at its time, in milliseconds.
const eventsAt = (events: TimedEvents): Stream.Stream<ComfySchema.RunEvent> =>
  Stream.mapEffect(Stream.fromIterable(events), ([at, event]) => Effect.as(TestClock.setTime(at), event))

const nodeSpans = (spans: ReadonlyArray<Tracer.NativeSpan>) =>
  Array.filter(spans, (span) => String.startsWith(span.name, "comfy.node"))

const nodeId = (span: Tracer.NativeSpan): string => {
  const id = span.attributes.get("comfy.node_id")
  return Predicate.isString(id) ? id : assert.fail(`${span.name} names no node`)
}

// Each node's spans, by its id in the workflow, with when they started and ended.
const nodeTimes = (spans: ReadonlyArray<Tracer.NativeSpan>) =>
  Array.map(nodeSpans(spans), (span) => [nodeId(span), startedAt(span), startedAt(span) + millis(span)] as const)

// The spans of a run whose events come at these times. Those of a node add up
// to the time `PromptState` gives it, however often it ran.
const traceOf = Effect.fnUntraced(function* (events: TimedEvents) {
  const { spans, tracer } = recording()
  const states = yield* Stream.runCollect(
    eventsAt(events).pipe(ComfyTrace.run({ workflow: looped }), PromptState.fold())
  ).pipe(Effect.withTracer(tracer))
  const summed = Array.reduce(nodeSpans(spans), Record.empty<string, number>(), (sums, span) =>
    Record.set(sums, nodeId(span), Option.getOrElse(Record.get(sums, nodeId(span)), () => 0) + millis(span))
  )
  const last = states.at(-1)
  const isTimed = PromptState.guards.Running(last) || PromptState.guards.Succeeded(last)
  assert.deepStrictEqual(summed, isTimed ? last.nodeMs : assert.fail("no snapshot of a run"))
  return spans
})

describe("ComfyTrace.run", () => {
  it.effect("gives nodes that run at the same time spans that overlap, each with its own steps", () =>
    Effect.gen(function* () {
      const spans = yield* traceOf([
        [0, reported({ "1": "running" })],
        [0, RunEvent.cases.Executing.make({ promptId, nodeId: "1" })],
        [10, reported({ "1": "running", "2": "running" })],
        [10, RunEvent.cases.Executing.make({ promptId, nodeId: "2" })],
        [1000, RunEvent.cases.Progress.make({ promptId, nodeId: "1", value: 1, max: 3 })],
        [2000, RunEvent.cases.Progress.make({ promptId, nodeId: "2", value: 5, max: 5 })],
        [3000, RunEvent.cases.Progress.make({ promptId, nodeId: "1", value: 3, max: 3 })],
        [5000, reported({ "1": "running", "2": "finished" })],
        [30_000, reported({ "1": "finished", "2": "finished" })],
        [30_001, reported({ "1": "finished", "2": "finished", "3": "running" })],
        [30_001, RunEvent.cases.Executing.make({ promptId, nodeId: "3" })],
        [31_001, RunEvent.cases.Succeeded.make({ promptId, outputs: {} })]
      ])
      assert.deepStrictEqual(nodeTimes(spans), [
        ["1", 0, 30_000],
        ["2", 10, 5000],
        ["3", 30_001, 31_001]
      ])
      assert.deepStrictEqual(
        Array.map(nodeSpans(spans), (span) => span.attributes.get("comfy.steps")),
        [3, 5, undefined]
      )
    })
  )

  it.effect("gives a node in a loop a span for each turn, and the node that starts the loop one over them all", () =>
    Effect.gen(function* () {
      const spans = yield* traceOf([
        [0, reported({ "8": "running" })],
        [0, RunEvent.cases.Executing.make({ promptId, nodeId: "8" })],
        // A helper of the loop's own, which ComfyUI shows as the node that starts it.
        [50, reported({ "8": "running", "8.0.0.iteration_0": ["running", "8"] })],
        [60, reported({ "8": "running", "8.0.0.iteration_0": ["finished", "8"] })],
        [100, reported({ "8": "running", [turn(0)]: ["running", "3"] })],
        [100, RunEvent.cases.Executing.make({ promptId, nodeId: turn(0) })],
        [600, RunEvent.cases.Progress.make({ promptId, nodeId: turn(0), value: 2, max: 2 })],
        [1100, reported({ "8": "running", [turn(0)]: ["finished", "3"] })],
        [1200, reported({ "8": "running", [turn(0)]: ["finished", "3"], [turn(1)]: ["running", "3"] })],
        [1200, RunEvent.cases.Executing.make({ promptId, nodeId: turn(1) })],
        [2200, RunEvent.cases.Progress.make({ promptId, nodeId: turn(1), value: 1, max: 2 })],
        [3200, reported({ "8": "running", [turn(0)]: ["finished", "3"], [turn(1)]: ["finished", "3"] })],
        [3300, reported({ "8": "finished", [turn(0)]: ["finished", "3"], [turn(1)]: ["finished", "3"] })]
      ])
      assert.deepStrictEqual(nodeTimes(spans), [
        ["8", 0, 3300],
        ["3", 100, 1100],
        ["3", 1200, 3200]
      ])
      assert.deepStrictEqual(
        Array.map(nodeSpans(spans), (span) => [span.name, span.attributes.get("comfy.steps")]),
        [
          ["comfy.node.StartLoop", undefined],
          ["comfy.node.KSampler", 2],
          ["comfy.node.KSampler", 1]
        ]
      )
    })
  )

  it.effect("gives turns of a node that overlap one span, with the steps of each turn's bar", () =>
    Effect.gen(function* () {
      const both = { [turn(0)]: ["running", "3"], [turn(1)]: ["running", "3"] } as const
      const spans = yield* traceOf([
        [0, reported({ [turn(0)]: ["running", "3"] })],
        [100, reported(both)],
        [200, RunEvent.cases.Progress.make({ promptId, nodeId: turn(0), value: 2, max: 4 })],
        [300, RunEvent.cases.Progress.make({ promptId, nodeId: turn(1), value: 1, max: 4 })],
        [400, RunEvent.cases.Progress.make({ promptId, nodeId: turn(0), value: 4, max: 4 })],
        [500, reported({ [turn(0)]: ["finished", "3"], [turn(1)]: ["running", "3"] })],
        [600, RunEvent.cases.Progress.make({ promptId, nodeId: turn(1), value: 4, max: 4 })],
        [700, reported({ [turn(0)]: ["finished", "3"], [turn(1)]: ["finished", "3"] })]
      ])
      assert.deepStrictEqual(nodeTimes(spans), [["3", 0, 700]])
      assert.deepStrictEqual(
        Array.map(nodeSpans(spans), (span) => span.attributes.get("comfy.steps")),
        [8]
      )
    })
  )

  it.effect("keeps the span of a turn a watch finds running, under the workflow's node once ComfyUI names it", () =>
    Effect.gen(function* () {
      const spans = yield* traceOf([
        [500, RunEvent.cases.Progress.make({ promptId, nodeId: turn(0), value: 1, max: 4 })],
        [600, reported({ "8": "running", "8.0.0.a": ["running", "8"], [turn(0)]: ["running", "3"] })],
        [1100, reported({ "8": "running", "8.0.0.a": ["finished", "8"], [turn(0)]: ["finished", "3"] })],
        [1200, RunEvent.cases.Succeeded.make({ promptId, outputs: {} })]
      ])
      assert.deepStrictEqual(nodeTimes(spans), [
        ["3", 500, 1100],
        ["8", 600, 1200]
      ])
      assert.deepStrictEqual(
        Array.map(nodeSpans(spans), (span) => span.attributes.get("comfy.class_type")),
        ["KSampler", "StartLoop"]
      )
    })
  )

  it.effect("gives a node that expands into others one span over them all", () =>
    Effect.gen(function* () {
      const spans = yield* traceOf([
        [0, reported({ "1": "running" })],
        [50, reported({ "1": "running", "1.0.0.a": ["running", "1"] })],
        [50, RunEvent.cases.Executing.make({ promptId, nodeId: "1.0.0.a" })],
        [950, reported({ "1": "running", "1.0.0.a": ["finished", "1"] })],
        [1000, reported({ "1": "finished", "1.0.0.a": ["finished", "1"] })]
      ])
      assert.deepStrictEqual(nodeTimes(spans), [["1", 0, 1000]])
    })
  )

  it.effect("ends a node's span while it waits for an input it asked for", () =>
    Effect.gen(function* () {
      // ComfyUI leaves a node that went back to waiting out of its reports.
      const spans = yield* traceOf([
        [0, reported({ "2": "running" })],
        [0, RunEvent.cases.Executing.make({ promptId, nodeId: "2" })],
        [10, reported({})],
        [20, reported({ "1": "running" })],
        [20, RunEvent.cases.Executing.make({ promptId, nodeId: "1" })],
        [5020, reported({ "1": "finished" })],
        [5030, reported({ "1": "finished", "2": "running" })],
        [5030, RunEvent.cases.Executing.make({ promptId, nodeId: "2" })],
        [5130, reported({ "1": "finished", "2": "finished" })]
      ])
      assert.deepStrictEqual(nodeTimes(spans), [
        ["2", 0, 10],
        ["1", 20, 5020],
        ["2", 5030, 5130]
      ])
    })
  )

  it.effect("times what it can of the nodes that ran while the WebSocket was down", () =>
    Effect.gen(function* () {
      // "3" ended while it was down, "1" ran and ended, and "2" started and
      // ended after ComfyUI told the new socket the node it started last.
      const spans = yield* traceOf([
        [0, reported({ "3": "running" })],
        [0, RunEvent.cases.Executing.make({ promptId, nodeId: "3" })],
        [8000, RunEvent.cases.Executing.make({ promptId, nodeId: "2" })],
        [9000, reported({ "3": "finished", "1": "finished", "2": "running" })],
        [9100, reported({ "3": "finished", "1": "finished", "2": "finished" })],
        [9100, RunEvent.cases.Succeeded.make({ promptId, outputs: {} })]
      ])
      assert.deepStrictEqual(nodeTimes(spans), [
        ["3", 0, 9000],
        ["2", 9000, 9100]
      ])
    })
  )

  it.effect("runs a node until the next one starts when ComfyUI reports no states", () =>
    Effect.gen(function* () {
      const spans = yield* traceOf([
        [0, RunEvent.cases.Executing.make({ promptId, nodeId: "1" })],
        [1000, RunEvent.cases.Executing.make({ promptId, nodeId: "2" })],
        [1500, RunEvent.cases.Progress.make({ promptId, nodeId: null, value: 1, max: 1 })],
        [3000, RunEvent.cases.Succeeded.make({ promptId, outputs: {} })]
      ])
      assert.deepStrictEqual(nodeTimes(spans), [
        ["1", 0, 1000],
        ["2", 1000, 3000]
      ])
    })
  )

  it.effect("names the nodes by the workflow of the Queued event when it has one", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      const events = Stream.make(
        RunEvent.cases.Queued.make({ promptId, queueNumber: 1, workflow }),
        RunEvent.cases.Executing.make({ promptId, nodeId: "3" })
      )
      yield* Stream.runDrain(ComfyTrace.run(events)).pipe(Effect.withTracer(tracer))
      assert.strictEqual(named(spans, "comfy.run").attributes.get("comfy.node_count"), 3)
      assert.strictEqual(nodeId(named(spans, "comfy.node.KSampler")), "3")
    })
  )

  it.effect("ends the span of every node still running when the run fails, is interrupted or is no longer read", () =>
    Effect.gen(function* () {
      const failure = new ComfyError.RunFailed({ promptId, nodeId: "2", message: "no credit" })
      const events = eventsAt([
        [0, reported({ "3": "running" })],
        [1000, reported({ "3": "finished", "1": "running", "2": "running" })]
      ])
      const ends = {
        failed: Stream.concat(events, Stream.fail(failure)),
        interrupted: Stream.concat(events, Stream.fromEffect(Effect.interrupt)),
        stopped: Stream.take(Stream.concat(events, Stream.never), 2)
      }
      const exits = yield* Effect.forEach(Record.values(ends), (stream) =>
        Effect.gen(function* () {
          const { spans, tracer } = recording()
          yield* Effect.exit(Stream.runDrain(stream.pipe(ComfyTrace.run({ workflow: looped })))).pipe(
            Effect.withTracer(tracer)
          )
          return Array.map(nodeSpans(spans), (span) => [nodeId(span), ended(span).exit] as const)
        })
      )
      const [failed, interrupted, stopped] = exits
      const done = ["3", Exit.void] as const
      assert.deepStrictEqual(failed, [done, ["1", Exit.fail(failure)], ["2", Exit.fail(failure)]])
      assert.deepStrictEqual(
        Array.map(interrupted ?? [], ([id, exit]) => [id, Exit.hasInterrupts(exit)]),
        [
          ["3", false],
          ["1", true],
          ["2", true]
        ]
      )
      assert.deepStrictEqual(stopped, [done, ["1", Exit.void], ["2", Exit.void]])
    })
  )

  it.effect("times the queue wait, the cached nodes and those that ran by when their events arrive", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      const events = timed([
        ["0 millis", RunEvent.cases.Queued.make({ promptId, queueNumber: 7 })],
        ["2 seconds", RunEvent.cases.Started.make({ promptId })],
        ["0 millis", RunEvent.cases.Cached.make({ promptId, nodes: ["4"] })],
        ["1 second", reported({ "3": "running" })],
        ["0 millis", RunEvent.cases.Executing.make({ promptId, nodeId: "3" })],
        ["2 seconds", RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 1, max: 4 })],
        ["1 second", RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 2, max: 4 })],
        ["2 seconds", RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 4, max: 4 })],
        ["500 millis", reported({ "3": "finished" })],
        ["500 millis", reported({ "3": "finished", "9": "running" })],
        ["0 millis", RunEvent.cases.Executing.make({ promptId, nodeId: "9" })],
        ["1 second", RunEvent.cases.Executed.make({ promptId, nodeId: "9", output: { text: ["done"] } })],
        ["0 millis", RunEvent.cases.Succeeded.make({ promptId, outputs: { "9": { text: ["done"] } } })]
      ])

      const passed = yield* Stream.runCollect(events.pipe(ComfyTrace.run({ workflow }))).pipe(Effect.withTracer(tracer))
      assert.lengthOf(passed, 13)

      assert.deepStrictEqual(
        Array.map(spans, (span) => span.name),
        [
          "comfy.run",
          "comfy.queue_wait",
          "comfy.node.CheckpointLoaderSimple",
          "comfy.node.KSampler",
          "comfy.node.SaveImage"
        ]
      )
      const run = named(spans, "comfy.run")
      for (const span of Array.drop(spans, 1)) {
        assert.strictEqual(parentOf(span), run.spanId, span.name)
        assert.isTrue(Exit.isSuccess(ended(span).exit), span.name)
      }

      assert.deepStrictEqual(attributes(run), {
        "comfy.node_count": 3,
        "comfy.prompt_id": promptId,
        "comfy.queue_number": 7
      })
      assert.strictEqual(millis(run), 10_000)
      assert.isTrue(Exit.isSuccess(ended(run).exit))

      const queueWait = named(spans, "comfy.queue_wait")
      assert.strictEqual(millis(queueWait), 2000)
      assert.deepStrictEqual(attributes(queueWait), { "comfy.queue_number": 7 })

      const loader = named(spans, "comfy.node.CheckpointLoaderSimple")
      assert.strictEqual(startedAt(loader), 2000)
      assert.strictEqual(millis(loader), 0)
      assert.deepStrictEqual(attributes(loader), {
        "comfy.node_id": "4",
        "comfy.cached": true,
        "comfy.class_type": "CheckpointLoaderSimple",
        "comfy.duration_ms": 0
      })

      // From when ComfyUI reports it running to when it reports it finished;
      // its rate from its first step to its last.
      const sampler = named(spans, "comfy.node.KSampler")
      assert.strictEqual(startedAt(sampler), 3000)
      assert.strictEqual(millis(sampler), 5500)
      assert.deepStrictEqual(attributes(sampler), {
        "comfy.node_id": "3",
        "comfy.cached": false,
        "comfy.class_type": "KSampler",
        "comfy.duration_ms": 5500,
        "comfy.steps": 4,
        "comfy.steps_per_second": 1
      })

      const save = named(spans, "comfy.node.SaveImage")
      assert.strictEqual(startedAt(save), 9000)
      assert.strictEqual(millis(save), 1000)
      assert.deepStrictEqual(attributes(save), {
        "comfy.node_id": "9",
        "comfy.cached": false,
        "comfy.class_type": "SaveImage",
        "comfy.duration_ms": 1000
      })
    })
  )

  it.effect("ends the spans still open with the failure, which the stream still fails with", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      const failure = new ComfyError.RunFailed({
        promptId,
        nodeId: "3",
        classType: "KSampler",
        message: "out of memory"
      })
      const events = timed(
        [
          ["0 millis", RunEvent.cases.Queued.make({ promptId, queueNumber: 1 })],
          ["1 second", RunEvent.cases.Started.make({ promptId })],
          ["0 millis", RunEvent.cases.Executing.make({ promptId, nodeId: "4" })],
          ["1 second", RunEvent.cases.Executing.make({ promptId, nodeId: "3" })],
          ["1 second", RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 1, max: 4 })]
        ],
        Stream.fromEffect(Effect.andThen(TestClock.adjust("1 second"), Effect.fail(failure)))
      )

      const error = yield* Effect.flip(Stream.runDrain(events.pipe(ComfyTrace.run({ workflow })))).pipe(
        Effect.withTracer(tracer)
      )
      assert.strictEqual(error, failure)

      const loader = named(spans, "comfy.node.CheckpointLoaderSimple")
      assert.isTrue(Exit.isSuccess(ended(loader).exit))
      assert.strictEqual(millis(loader), 1000)
      const sampler = named(spans, "comfy.node.KSampler")
      assert.strictEqual(failureOf(sampler), failure)
      assert.strictEqual(millis(sampler), 2000)
      assert.strictEqual(sampler.attributes.get("comfy.steps"), 1)
      // One reading gives no rate.
      assert.isFalse(sampler.attributes.has("comfy.steps_per_second"))
      assert.strictEqual(failureOf(named(spans, "comfy.run")), failure)
    })
  )

  it.effect("ends the queue wait with a failure that comes before the prompt starts", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      const gone = new ComfyError.PromptNotFound({ promptId })
      const events = timed(
        [["0 millis", RunEvent.cases.Queued.make({ promptId, queueNumber: 2 })]],
        Stream.fromEffect(Effect.andThen(TestClock.adjust("3 seconds"), Effect.fail(gone)))
      )

      yield* Effect.flip(Stream.runDrain(events.pipe(ComfyTrace.run()))).pipe(Effect.withTracer(tracer))

      assert.deepStrictEqual(
        Array.map(spans, (span) => span.name),
        ["comfy.run", "comfy.queue_wait"]
      )
      const queueWait = named(spans, "comfy.queue_wait")
      assert.strictEqual(failureOf(queueWait), gone)
      assert.strictEqual(millis(queueWait), 3000)
    })
  )

  it.effect("names a node by its id alone without the workflow, and opens one a watch finds running", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      // A watch that began while node 3 ran: its first event is a step.
      const events = timed([
        ["0 millis", RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 3, max: 4 })],
        ["1 second", RunEvent.cases.Progress.make({ promptId, nodeId: null, value: 4, max: 4 })],
        ["1 second", RunEvent.cases.Executing.make({ promptId, nodeId: "9" })],
        ["1 second", RunEvent.cases.Succeeded.make({ promptId, outputs: {} })]
      ])

      yield* Stream.runDrain(ComfyTrace.run(events)).pipe(Effect.withTracer(tracer))

      assert.deepStrictEqual(
        Array.map(spans, (span) => span.name),
        ["comfy.run", "comfy.node", "comfy.node"]
      )
      assert.deepStrictEqual(attributes(named(spans, "comfy.run")), { "comfy.prompt_id": promptId })
      const [, sampler, save] = spans
      assert.deepStrictEqual(sampler === undefined ? {} : attributes(sampler), {
        "comfy.node_id": "3",
        "comfy.cached": false,
        "comfy.duration_ms": 2000,
        "comfy.steps": 4,
        "comfy.steps_per_second": 1
      })
      assert.deepStrictEqual(save === undefined ? {} : attributes(save), {
        "comfy.node_id": "9",
        "comfy.cached": false,
        "comfy.duration_ms": 1000
      })
    })
  )

  it.effect("counts the steps of every bar a node shows", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      const events = timed([
        ["0 millis", RunEvent.cases.Executing.make({ promptId, nodeId: "3" })],
        ["1 second", RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 1, max: 2 })],
        ["1 second", RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 2, max: 2 })],
        // A second bar, of another length.
        ["1 second", RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 1, max: 3 })],
        ["1 second", RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 3, max: 3 })],
        // A third, of the same length, that starts again.
        ["1 second", RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 1, max: 3 })],
        ["0 millis", RunEvent.cases.Succeeded.make({ promptId, outputs: {} })]
      ])

      yield* Stream.runDrain(events.pipe(ComfyTrace.run({ workflow }))).pipe(Effect.withTracer(tracer))

      const sampler = named(spans, "comfy.node.KSampler")
      assert.strictEqual(sampler.attributes.get("comfy.steps"), 6)
      // From the second reading on.
      assert.strictEqual(sampler.attributes.get("comfy.steps_per_second"), 4 / 3)
    })
  )

  it.effect("ends every span when the caller stops reading", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      const events = timed([
        ["0 millis", RunEvent.cases.Queued.make({ promptId, queueNumber: 1 })],
        ["1 second", RunEvent.cases.Started.make({ promptId })],
        ["1 second", RunEvent.cases.Executing.make({ promptId, nodeId: "3" })],
        ["1 second", RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 1, max: 4 })]
      ])

      yield* Stream.runDrain(Stream.take(events.pipe(ComfyTrace.run({ workflow })), 3)).pipe(Effect.withTracer(tracer))

      assert.deepStrictEqual(
        Array.map(spans, (span) => span.name),
        ["comfy.run", "comfy.queue_wait", "comfy.node.KSampler"]
      )
      for (const span of spans) {
        ended(span)
      }
      assert.strictEqual(millis(named(spans, "comfy.node.KSampler")), 0)
    })
  )

  it.effect("ends its span when it is interrupted as the span is made", () =>
    Effect.gen(function* () {
      const spans: Array<Tracer.NativeSpan> = []
      const interrupting = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options)
          spans.push(span)
          Fiber.getCurrent()?.interruptUnsafe()
          return span
        }
      })
      const run = yield* Effect.forkChild(
        Stream.runDrain(Stream.never.pipe(ComfyTrace.run({ workflow }))).pipe(Effect.withTracer(interrupting))
      )
      yield* Fiber.await(run)
      assert.deepStrictEqual(
        Array.map(spans, (span) => span.name),
        ["comfy.run"]
      )
      assert.isTrue(Exit.isFailure(ended(named(spans, "comfy.run")).exit))
    })
  )

  it.effect("keeps a node's span, and ends it, when it is interrupted as the span is made", () =>
    Effect.gen(function* () {
      const spans: Array<Tracer.NativeSpan> = []
      const interrupting = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options)
          spans.push(span)
          if (span.name === "comfy.node.KSampler") {
            Fiber.getCurrent()?.interruptUnsafe()
          }
          return span
        }
      })
      const events = timed([["0 millis", RunEvent.cases.Executing.make({ promptId, nodeId: "3" })]], Stream.never)
      const run = yield* Effect.forkChild(
        Stream.runDrain(events.pipe(ComfyTrace.run({ workflow }))).pipe(Effect.withTracer(interrupting))
      )
      yield* Fiber.await(run)
      assert.isTrue(Exit.isFailure(ended(named(spans, "comfy.node.KSampler")).exit))
      assert.isTrue(Exit.isFailure(ended(named(spans, "comfy.run")).exit))
    })
  )

  it.effect("ends the queue wait at an output, the first event of a watch that began late", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      const events = timed([
        ["0 millis", RunEvent.cases.Queued.make({ promptId, queueNumber: 1 })],
        ["1 second", RunEvent.cases.Executed.make({ promptId, nodeId: "9", output: {} })],
        ["1 second", RunEvent.cases.Succeeded.make({ promptId, outputs: {} })]
      ])
      yield* Stream.runDrain(events.pipe(ComfyTrace.run({ workflow }))).pipe(Effect.withTracer(tracer))
      assert.strictEqual(millis(named(spans, "comfy.queue_wait")), 1000)
    })
  )

  it.effect("records no negative time when the system clock is set back", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      const events = Stream.concat(
        timed([["10 seconds", RunEvent.cases.Executing.make({ promptId, nodeId: "3" })]]),
        Stream.fromEffect(Effect.as(TestClock.setTime(1000), RunEvent.cases.Succeeded.make({ promptId, outputs: {} })))
      )
      yield* Stream.runDrain(events.pipe(ComfyTrace.run({ workflow }))).pipe(Effect.withTracer(tracer))
      assert.strictEqual(millis(named(spans, "comfy.node.KSampler")), 0)
      assert.strictEqual(attributes(named(spans, "comfy.node.KSampler"))["comfy.duration_ms"], 0)
    })
  )

  it.effect("records no time when the tracer's timing is off", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      const events = timed([
        ["1 second", RunEvent.cases.Executing.make({ promptId, nodeId: "3" })],
        ["1 second", RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 1, max: 2 })],
        ["1 second", RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 2, max: 2 })],
        ["1 second", RunEvent.cases.Succeeded.make({ promptId, outputs: {} })]
      ])

      yield* Stream.runDrain(events.pipe(ComfyTrace.run({ workflow }))).pipe(
        Effect.withTracer(tracer),
        Effect.provideService(References.TracerTimingEnabled, false)
      )

      const sampler = named(spans, "comfy.node.KSampler")
      assert.strictEqual(sampler.status.startTime, 0n)
      assert.strictEqual(ended(sampler).endTime, 0n)
      assert.strictEqual(sampler.attributes.get("comfy.duration_ms"), 0)
      assert.strictEqual(sampler.attributes.get("comfy.steps"), 2)
      assert.isFalse(sampler.attributes.has("comfy.steps_per_second"))
    })
  )
})

const busy = { ...Samples.txt2img, "3": { class_type: "Busy", inputs: {} } }

layer(FakeComfy.layerClient, { buildPerTest: true })("ComfyTrace.run on the fake ComfyUI", (fake) => {
  fake.effect("nests the client's spans under the run and times a node by the fake's events", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      const comfy = yield* ComfyClient.ComfyClient
      const server = yield* FakeComfy.Fake
      const events = yield* Stream.toQueue(comfy("Run", { workflow: busy }).pipe(ComfyTrace.run({ workflow: busy })), {
        capacity: "unbounded"
      }).pipe(Effect.withTracer(tracer))
      // The `Busy` node runs until it is released, after its first step.
      for (;;) {
        const event = yield* Queue.take(events)
        if (RunEvent.guards.Progress(event)) {
          break
        }
      }
      yield* TestClock.adjust("4 seconds")
      yield* server.release
      const rest = yield* Queue.collect(events)
      assert.isTrue(Array.some(rest, (event) => RunEvent.guards.Succeeded(event)))

      const run = named(spans, "comfy.run")
      assert.deepStrictEqual(
        Array.map(comfySpans(spans), (span) => span.name),
        [
          "comfy.run",
          "comfy.queue_wait",
          "comfy.node.Busy",
          "comfy.node.CheckpointLoaderSimple",
          "comfy.node.VAEDecode",
          "comfy.node.SaveImage"
        ]
      )
      // The RPC client's span for the call is the run's child.
      const client = Array.findFirst(spans, (span) => span.name === "Run" && span.kind === "client")
      assert.strictEqual(Option.map(client, (span) => parentOf(span)).pipe(Option.getOrUndefined), run.spanId)

      const node = named(spans, "comfy.node.Busy")
      assert.strictEqual(millis(node), 4000)
      assert.strictEqual(node.attributes.get("comfy.steps"), 2)
      assert.strictEqual(node.attributes.get("comfy.steps_per_second"), 1 / 4)
      assert.strictEqual(run.attributes.get("comfy.node_count"), 7)
    })
  )
})

layer(
  FakeComfy.layerClientWith({
    onPrompt: () =>
      Effect.succeed(
        FakeComfy.Outcome.cases.Fail.make({
          nodeId: "3",
          exceptionType: "torch.OutOfMemoryError",
          message: "CUDA out of memory",
          progress: {
            "3": [
              { value: 1, max: 3 },
              { value: 2, max: 3 }
            ]
          }
        })
      )
  }),
  { buildPerTest: true }
)("ComfyTrace.run on a fake ComfyUI whose node fails", (failing) => {
  failing.effect("ends the failing node's span and the run's with the failure", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      const comfy = yield* ComfyClient.ComfyClient
      const sampled = Samples.txt2img
      const error = yield* Effect.flip(
        Stream.runDrain(comfy("Run", { workflow: sampled }).pipe(ComfyTrace.run({ workflow: sampled })))
      ).pipe(Effect.withTracer(tracer))
      assert.instanceOf(error, ComfyError.RunFailed)

      const nodes = Array.filter(comfySpans(spans), (span) => String.startsWith(span.name, "comfy.node."))
      // The fake runs each node the sampler needs, one at a time, then fails at it.
      assert.deepStrictEqual(
        Array.map(nodes, (span) => span.attributes.get("comfy.node_id")),
        ["4", "6", "7", "5", "3"]
      )
      for (const span of Array.dropRight(nodes, 1)) {
        assert.isTrue(Exit.isSuccess(ended(span).exit), span.name)
      }
      const sampler = named(spans, "comfy.node.KSampler")
      assert.strictEqual(failureOf(sampler), error)
      assert.strictEqual(sampler.attributes.get("comfy.steps"), 2)
      assert.strictEqual(failureOf(named(spans, "comfy.run")), error)
    })
  )
})
