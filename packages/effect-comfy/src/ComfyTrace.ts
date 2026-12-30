/**
 * Spans for what a prompt does as it runs, made from its `RunEvent` stream.
 * It is opt in: `ComfyTrace.run` is a stream combinator, so it traces a
 * `Run`, `RunTemplate` or `WatchPrompt` stream from any client, in process,
 * through a `ComfyHost` or a pool, and adds nothing to a stream it is not
 * given.
 *
 * ```ts
 * comfy("Run", { workflow }).pipe(ComfyTrace.run({ workflow }))
 * ```
 *
 * The spans, all ended with how the stream ended (a `RunFailed`, say):
 *
 * - `comfy.run`: the whole stream, with `comfy.prompt_id`, `comfy.queue_number`
 *   and, given the workflow, `comfy.node_count`. The spans the stream makes
 *   itself (the RPC client's, the handlers') are its children.
 * - `comfy.queue_wait`: from `Queued` to the first event that shows the
 *   prompt running. A `WatchPrompt` of a prompt that already runs gets a short
 *   one, from its `Queued` to its next event.
 * - `comfy.node.<class_type>`: each time a node ran, and each node that came
 *   from the cache, with `comfy.node_id` (its id in the workflow),
 *   `comfy.class_type`, `comfy.cached`, `comfy.duration_ms` and, for a node
 *   that reported steps, `comfy.steps` (the steps it did, over each of its
 *   progress bars) and `comfy.steps_per_second`. The rate is counted from the
 *   node's second reading to its last, or from its first when there are two, so
 *   the time before (a sampler loading its model) does not count. A cached
 *   node's span takes no time.
 *
 * A node's span lasts while ComfyUI reports it running (`ProgressState`), so
 * the spans of nodes that run at the same time, as API nodes do, overlap. From
 * a version that reports no states, it lasts until the next node's `Executing`
 * or `Succeeded`. A node has a span for each time it ran, which add up to its
 * `nodeMs` in `PromptState`:
 *
 * - In a loop, a node has a span for each turn, and the node that starts the
 *   loop one over all of them. Turns of a node that overlap share one.
 * - A node that expands into others has one span over them all.
 * - A node that had to wait for an input it asked for has one span before the
 *   wait and one after.
 *
 * What ComfyUI sent while the WebSocket was down is lost: a node that ended
 * then has a span until ComfyUI next reports the nodes' states
 * (`ProgressState`), which can be later than the first event after, one that
 * started then has it from that report, and one that did both has none. When
 * the stream fails or stops, every span still open ends with that, also those
 * of the nodes that ran beside the one that failed, which a `RunFailed` names.
 *
 * The class of a node comes from the workflow, which the caller of `Run` has,
 * and which a `RunTemplate` run with `withWorkflow` tells itself. Without it,
 * as for a `WatchPrompt`, a node's span is `comfy.node`, named by
 * its `comfy.node_id` alone: a span name is meant to name a kind of work, and
 * an id names a different node in each workflow. Nothing else of the workflow
 * is recorded: no input, no title, no file name, since they are the data of
 * an app's users.
 *
 * Spans are timed by when the events arrive, as Effect's `Clock` reads them,
 * so `TestClock` drives them in tests.
 *
 * @since 0.0.4
 */
import { BigInt, Clock, Effect, Exit, Function, Option, Record, Ref, References, Stream, Tracer } from "effect"
import { RunEvent } from "./ComfySchema.ts"
import * as RunTracker from "./internal/runTracker.ts"
import type { ApiWorkflow } from "./workflow/ApiWorkflow.ts"

/**
 * What `run` is told about the run besides its events.
 *
 * @since 0.0.4
 * @category models
 */
export interface Options {
  /** The workflow the prompt runs, in the API format: names each node's span by its class. */
  readonly workflow?: ApiWorkflow | undefined
}

interface Tracking {
  readonly tracker: RunTracker.Tracker
  readonly queueWait: Tracer.Span | undefined
  // Of each node that runs, by its id in the workflow.
  readonly spans: Record.ReadonlyRecord<string, Tracer.Span>
}

// When an event arrived, as Effect times a span: zero when timing is off.
const now = Effect.flatMap(References.TracerTimingEnabled, (timing) =>
  timing ? Clock.currentTimeNanos : Effect.succeed(0n)
)

const millis = (nanos: bigint): number => Number(nanos) / 1_000_000

// Ends a span at `at`, or at its start when that is later: `at` is read before
// the span is made, and the system clock can be set back.
const endSpan = (span: Tracer.Span, at: bigint, exit: Exit.Exit<unknown, unknown>): void =>
  span.end(BigInt.max(at, span.status.startTime), exit)

const classOf = (workflow: ApiWorkflow | undefined, id: string): Option.Option<string> =>
  Option.map(workflow === undefined ? Option.none() : Record.get(workflow, id), (node) => node.class_type)

// What names a node, by its id in the workflow.
const namesOf = (workflow: ApiWorkflow | undefined, id: string): Record.ReadonlyRecord<string, string> => ({
  "comfy.node_id": id,
  ...Option.match(classOf(workflow, id), { onNone: () => ({}), onSome: (name) => ({ "comfy.class_type": name }) })
})

const nodeSpan = (
  run: Tracer.Span,
  workflow: ApiWorkflow | undefined,
  id: string,
  cached: boolean
): Effect.Effect<Tracer.Span> =>
  Effect.makeSpan(
    Option.match(classOf(workflow, id), { onNone: () => "comfy.node", onSome: (name) => `comfy.node.${name}` }),
    { parent: run, attributes: { ...namesOf(workflow, id), "comfy.cached": cached } }
  )

// Ends the span of each node whose turn ended.
const endNodes = (
  spans: Tracking["spans"],
  { ended, tracker }: RunTracker.Step,
  at: bigint,
  exit: Exit.Exit<unknown, unknown>
): void => {
  const both = Record.intersection(spans, ended, (span, { steps }) => ({ span, steps }))
  for (const [id, { span, steps }] of Record.toEntries(both)) {
    const rate = steps === undefined ? undefined : RunTracker.rateOf(steps)
    const attributes = {
      // Again, since a loop's copy may have had only its own id when it began.
      ...namesOf(tracker.workflow, id),
      "comfy.duration_ms": millis(BigInt.max(at - span.status.startTime, 0n)),
      ...(steps === undefined ? {} : { "comfy.steps": steps.value }),
      ...(rate === undefined ? {} : { "comfy.steps_per_second": rate })
    }
    for (const [key, value] of Record.toEntries<string, unknown>(attributes)) {
      span.attribute(key, value)
    }
    endSpan(span, at, exit)
  }
}

const queued = Effect.fnUntraced(function* (
  run: Tracer.Span,
  { queueWait }: Tracking,
  { queueNumber, workflow }: typeof RunEvent.cases.Queued.Type
) {
  run.attribute("comfy.queue_number", queueNumber)
  if (workflow !== undefined) {
    run.attribute("comfy.node_count", Record.size(workflow))
  }
  return (
    queueWait ??
    (yield* Effect.makeSpan("comfy.queue_wait", { parent: run, attributes: { "comfy.queue_number": queueNumber } }))
  )
})

const react = Effect.fnUntraced(function* (run: Tracer.Span, before: Tracking, event: RunEvent, at: bigint) {
  const step = RunTracker.track(before.tracker, event, millis(at))
  const { began, tracker } = step
  if (RunEvent.guards.Queued(event)) {
    return { ...before, tracker, queueWait: yield* queued(run, before, event) }
  }
  // The prompt runs: it waits in the queue no more.
  if (before.queueWait !== undefined) {
    endSpan(before.queueWait, at, Exit.void)
  }
  for (const id of RunEvent.guards.Cached(event) ? event.nodes : []) {
    const span = yield* nodeSpan(run, tracker.workflow, id, true)
    span.attribute("comfy.duration_ms", 0)
    span.end(span.status.startTime, Exit.void)
  }
  const spans = Record.mapKeys(before.spans, (id) => RunTracker.shownAs(tracker.nodes, id))
  endNodes(spans, step, at, Exit.void)
  const begun = yield* Effect.forEach(began, (id) =>
    Effect.map(nodeSpan(run, tracker.workflow, id, false), (span) => [id, span] as const)
  )
  const running = Record.filter(spans, (_, id) => Record.has(tracker.running, id))
  return { tracker, queueWait: undefined, spans: { ...running, ...Record.fromEntries(begun) } }
})

const observe = Effect.fnUntraced(function* (run: Tracer.Span, tracking: Ref.Ref<Tracking>, event: RunEvent) {
  const at = yield* now
  if (!run.attributes.has("comfy.prompt_id")) {
    run.attribute("comfy.prompt_id", event.promptId)
  }
  yield* Ref.set(tracking, yield* react(run, yield* Ref.get(tracking), event, at))
})

const end = Effect.fnUntraced(function* (
  run: Tracer.Span,
  tracking: Ref.Ref<Tracking>,
  exit: Exit.Exit<unknown, unknown>
) {
  const at = yield* now
  const { queueWait, spans, tracker } = yield* Ref.get(tracking)
  endNodes(spans, RunTracker.stop(tracker, millis(at)), at, exit)
  if (queueWait !== undefined) {
    endSpan(queueWait, at, exit)
  }
  endSpan(run, at, exit)
})

const traced = <E, R>(
  self: Stream.Stream<RunEvent, E, R>,
  options: Options | undefined
): Stream.Stream<RunEvent, E, R> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const workflow = options?.workflow
      const tracking = yield* Ref.make<Tracking>({
        tracker: RunTracker.make(workflow),
        queueWait: undefined,
        spans: {}
      })
      // The span ends with the scope it is made in, so an interruption between
      // the two leaves none open.
      const run = yield* Effect.acquireRelease(
        Effect.makeSpan("comfy.run", {
          attributes: workflow === undefined ? {} : { "comfy.node_count": Record.size(workflow) }
        }),
        (made, exit) => end(made, tracking, exit)
      )
      return self.pipe(
        // Whole or not at all: a span made and not kept would never end.
        Stream.tap((event) => Effect.uninterruptible(observe(run, tracking, event))),
        Stream.provideService(Tracer.ParentSpan, run)
      )
    })
  )

/**
 * Traces a run as it streams: `comfy.run` over the whole stream,
 * `comfy.queue_wait` while the prompt waits, and a `comfy.node.<class_type>`
 * each time a node runs, as the module doc describes. The events pass through
 * as they are.
 *
 * **Example** (Tracing a run of the fake ComfyUI)
 *
 * ```ts import.meta.vitest
 * import { Effect, Stream, Tracer } from "effect"
 * import { ComfyClient, ComfyTrace } from "effect-comfy"
 * import { FakeComfy, Samples } from "effect-comfy/testing"
 *
 * const spans: Array<Tracer.NativeSpan> = []
 * const tracer = Tracer.make({
 *   span(options) {
 *     const span = new Tracer.NativeSpan(options)
 *     spans.push(span)
 *     return span
 *   }
 * })
 *
 * const workflow = Samples.txt2img
 * const program = Effect.gen(function* () {
 *   const comfy = yield* ComfyClient.ComfyClient
 *   yield* Stream.runDrain(comfy("Run", { workflow }).pipe(ComfyTrace.run({ workflow })))
 * })
 * await Effect.runPromise(program.pipe(Effect.withTracer(tracer), Effect.provide(FakeComfy.layerClient)))
 *
 * const names = spans.map((span) => span.name).filter((name) => name.startsWith("comfy."))
 * names // => ["comfy.run", "comfy.queue_wait", "comfy.node.CheckpointLoaderSimple", "comfy.node.CLIPTextEncode", "comfy.node.CLIPTextEncode", "comfy.node.EmptyLatentImage", "comfy.node.KSampler", "comfy.node.VAEDecode", "comfy.node.SaveImage"]
 * spans.find((span) => span.name === "comfy.node.KSampler")?.attributes.get("comfy.steps") // => 2
 * ```
 *
 * @since 0.0.4
 * @category tracing
 */
export const run: {
  (options?: Options): <E, R>(self: Stream.Stream<RunEvent, E, R>) => Stream.Stream<RunEvent, E, R>
  <E, R>(self: Stream.Stream<RunEvent, E, R>, options?: Options): Stream.Stream<RunEvent, E, R>
} = Function.dual(
  (args) => Stream.isStream(args[0]),
  <E, R>(self: Stream.Stream<RunEvent, E, R>, options?: Options): Stream.Stream<RunEvent, E, R> => traced(self, options)
)
