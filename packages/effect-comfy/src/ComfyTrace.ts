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
 *   node's first step to its last, so the time before the first (a sampler
 *   loading its model) does not count. A cached node's span takes no time.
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
 * then has a span until the first event after, one that started then has it
 * from that event, and one that did both has none. When the stream fails or
 * stops, every span still open ends with that, also those of the nodes that ran
 * beside the one that failed, which a `RunFailed` names.
 *
 * The class of a node comes from the workflow, which the caller of `Run` has.
 * Without it, as for a `WatchPrompt`, a node's span is `comfy.node`, named by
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
import { Array, BigInt, Clock, Effect, Exit, Function, Option, Record, Ref, References, Stream, Tracer } from "effect"
import { type NodeProgress, RunEvent } from "./ComfySchema.ts"
import { runningNodes, shownAs } from "./internal/runningNodes.ts"
import { nodeOf } from "./internal/workflowNode.ts"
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

// The run's span, which the others are children of, and its workflow.
interface Trace {
  readonly run: Tracer.Span
  readonly workflow: ApiWorkflow | undefined
}

interface Bar {
  readonly value: number
  readonly max: number
}

// A node's span while it runs, and its progress so far: the bar it shows now,
// the steps of those before, and its first and last readings. A loop's copies
// of the node, and the nodes it expanded into, may each show one, so the bars
// are kept by ComfyUI's own ids.
interface Running {
  readonly span: Tracer.Span
  readonly earlierSteps: number
  readonly bars: Record.ReadonlyRecord<string, Bar>
  readonly first: { readonly steps: number; readonly at: bigint } | undefined
  readonly lastAt: bigint
}

interface Tracking {
  readonly queueWait: Tracer.Span | undefined
  // By the node's id in the workflow.
  readonly running: Record.ReadonlyRecord<string, Running>
  // The node ComfyUI named last, which a progress event without one is about.
  readonly current: string | undefined
  // The last state ComfyUI reported of each node.
  readonly nodes: Record.ReadonlyRecord<string, NodeProgress>
}

const untracked: Tracking = { queueWait: undefined, running: {}, current: undefined, nodes: {} }

// When an event arrived, as Effect times a span: zero when timing is off.
const now = Effect.flatMap(References.TracerTimingEnabled, (timing) =>
  timing ? Clock.currentTimeNanos : Effect.succeed(0n)
)

const stepsOf = (node: Pick<Running, "bars" | "earlierSteps">): number =>
  Array.reduce(Record.values(node.bars), node.earlierSteps, (steps, bar) => steps + bar.value)

// Ends a span at `at`, or at its start when that is later: `at` is read before
// the span is made, and the system clock can be set back.
const endSpan = (span: Tracer.Span, at: bigint, exit: Exit.Exit<unknown, unknown>): void =>
  span.end(BigInt.max(at, span.status.startTime), exit)

const endNode = (node: Running, at: bigint, exit: Exit.Exit<unknown, unknown>): Effect.Effect<void> =>
  Effect.sync(() => {
    const { span } = node
    span.attribute("comfy.duration_ms", Number(BigInt.max(at - span.status.startTime, 0n)) / 1_000_000)
    if (node.first !== undefined) {
      const steps = stepsOf(node)
      const seconds = Number(node.lastAt - node.first.at) / 1_000_000_000
      span.attribute("comfy.steps", steps)
      if (steps > node.first.steps && seconds > 0) {
        span.attribute("comfy.steps_per_second", (steps - node.first.steps) / seconds)
      }
    }
    endSpan(span, at, exit)
  })

// A progress reading of `source`, ComfyUI's id. A bar of another length, or one
// that went back, is its next bar.
const read = (node: Running, source: string, { max, value }: Bar, at: bigint): Running => {
  const replaced = Option.filter(Record.get(node.bars, source), (bar) => max !== bar.max || value < bar.value)
  const earlierSteps = node.earlierSteps + Option.match(replaced, { onNone: () => 0, onSome: (bar) => bar.value })
  const bars = Record.set(node.bars, source, { value, max })
  return {
    ...node,
    earlierSteps,
    bars,
    first: node.first ?? { steps: stepsOf({ earlierSteps, bars }), at },
    lastAt: at
  }
}

const classOf = (trace: Trace, id: string): Option.Option<string> =>
  Option.map(trace.workflow === undefined ? Option.none() : nodeOf(trace.workflow, id), (node) => node.class_type)

// What names a node, by its id in the workflow.
const namesOf = (trace: Trace, id: string): Record.ReadonlyRecord<string, string> => ({
  "comfy.node_id": id,
  ...Option.match(classOf(trace, id), { onNone: () => ({}), onSome: (name) => ({ "comfy.class_type": name }) })
})

const nodeSpan = (trace: Trace, id: string, cached: boolean): Effect.Effect<Tracer.Span> =>
  Effect.makeSpan(
    Option.match(classOf(trace, id), { onNone: () => "comfy.node", onSome: (name) => `comfy.node.${name}` }),
    { parent: trace.run, attributes: { ...namesOf(trace, id), "comfy.cached": cached } }
  )

// The prompt runs: it waits in the queue no more.
const started = (state: Tracking, at: bigint): Effect.Effect<Tracking> =>
  Effect.sync(() => {
    if (state.queueWait !== undefined) {
      endSpan(state.queueWait, at, Exit.void)
    }
    return { ...state, queueWait: undefined }
  })

// A watch that began while a loop ran may know a copy by its own id only, until
// ComfyUI reports which node shows it.
const renamed = (trace: Trace, state: Tracking, nodes: Tracking["nodes"]): Effect.Effect<Tracking["running"]> =>
  Effect.sync(() => {
    for (const [id, node] of Record.toEntries(state.running)) {
      const shown = shownAs(nodes, id)
      if (shown !== id) {
        for (const [key, value] of Record.toEntries(namesOf(trace, shown))) {
          node.span.attribute(key, value)
        }
      }
    }
    return Record.mapKeys(state.running, (id) => shownAs(nodes, id))
  })

// Ends the span of each node that stopped, and starts one for each that began.
const followed = Effect.fnUntraced(function* (trace: Trace, state: Tracking, event: RunEvent, at: bigint) {
  const nodes = RunEvent.guards.ProgressState(event) ? { ...state.nodes, ...event.nodes } : state.nodes
  const current = RunEvent.guards.Executing(event)
    ? event.nodeId
    : RunEvent.guards.Progress(event)
      ? (state.current ?? event.nodeId ?? undefined)
      : state.current
  const ids = runningNodes(event, { running: Record.keys(state.running), current, nodes })
  const before = yield* renamed(trace, state, nodes)
  yield* Effect.forEach(
    Record.values(Record.filter(before, (_, id) => !Array.contains(ids, id))),
    (node) => endNode(node, at, Exit.void),
    { discard: true }
  )
  const begun = yield* Effect.forEach(
    Array.filter(ids, (id) => !Record.has(before, id)),
    (id) =>
      Effect.map(nodeSpan(trace, id, false), (span): readonly [id: string, node: Running] => [
        id,
        { span, earlierSteps: 0, bars: {}, first: undefined, lastAt: at }
      ])
  )
  const running = { ...Record.filter(before, (_, id) => Array.contains(ids, id)), ...Record.fromEntries(begun) }
  return { ...state, running, current, nodes }
})

const cached = (trace: Trace, ids: ReadonlyArray<string>): Effect.Effect<void> =>
  Effect.forEach(
    ids,
    (id) =>
      Effect.flatMap(nodeSpan(trace, id, true), (span) =>
        Effect.sync(() => {
          span.attribute("comfy.duration_ms", 0)
          span.end(span.status.startTime, Exit.void)
        })
      ),
    { discard: true }
  )

const progress = (state: Tracking, reading: Bar & { readonly nodeId: string | null }, at: bigint): Tracking => {
  const source = reading.nodeId ?? state.current
  if (source === undefined) {
    return state
  }
  const running = Record.modify(state.running, shownAs(state.nodes, source), (node) => read(node, source, reading, at))
  return { ...state, running: Option.getOrElse(running, () => state.running) }
}

const queued = Effect.fnUntraced(function* (trace: Trace, state: Tracking, number: number) {
  trace.run.attribute("comfy.queue_number", number)
  if (state.queueWait !== undefined) {
    return state
  }
  const queueWait = yield* Effect.makeSpan("comfy.queue_wait", {
    parent: trace.run,
    attributes: { "comfy.queue_number": number }
  })
  return { ...state, queueWait }
})

const react = Effect.fnUntraced(function* (trace: Trace, state: Tracking, event: RunEvent, at: bigint) {
  if (RunEvent.guards.Queued(event)) {
    return yield* queued(trace, state, event.queueNumber)
  }
  const begun = yield* started(state, at)
  if (RunEvent.guards.Cached(event)) {
    yield* cached(trace, event.nodes)
  }
  const after = yield* followed(trace, begun, event, at)
  return RunEvent.guards.Progress(event) ? progress(after, event, at) : after
})

const observe = Effect.fnUntraced(function* (trace: Trace, tracking: Ref.Ref<Tracking>, event: RunEvent) {
  const at = yield* now
  if (!trace.run.attributes.has("comfy.prompt_id")) {
    trace.run.attribute("comfy.prompt_id", event.promptId)
  }
  yield* Ref.set(tracking, yield* react(trace, yield* Ref.get(tracking), event, at))
})

const end = Effect.fnUntraced(function* (trace: Trace, tracking: Ref.Ref<Tracking>, exit: Exit.Exit<unknown, unknown>) {
  const at = yield* now
  const { queueWait, running } = yield* Ref.getAndSet(tracking, untracked)
  yield* Effect.forEach(Record.values(running), (node) => endNode(node, at, exit), { discard: true })
  if (queueWait !== undefined) {
    endSpan(queueWait, at, exit)
  }
  endSpan(trace.run, at, exit)
})

const traced = <E, R>(
  self: Stream.Stream<RunEvent, E, R>,
  options: Options | undefined
): Stream.Stream<RunEvent, E, R> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const workflow = options?.workflow
      const tracking = yield* Ref.make(untracked)
      // The span ends with the scope it is made in, so an interruption between
      // the two leaves none open.
      const trace = yield* Effect.acquireRelease(
        Effect.map(
          Effect.makeSpan("comfy.run", {
            attributes: workflow === undefined ? {} : { "comfy.node_count": Record.size(workflow) }
          }),
          (run): Trace => ({ run, workflow })
        ),
        (made, exit) => end(made, tracking, exit)
      )
      return self.pipe(
        // Whole or not at all: a span made and not kept would never end.
        Stream.tap((event) => Effect.uninterruptible(observe(trace, tracking, event))),
        Stream.provideService(Tracer.ParentSpan, trace.run)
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
 * names // => ["comfy.run", "comfy.queue_wait", "comfy.node.CheckpointLoaderSimple", "comfy.node.KSampler", "comfy.node.SaveImage"]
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
