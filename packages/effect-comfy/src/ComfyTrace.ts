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
 * - `comfy.node.<class_type>`: each node that ran or came from the cache, from
 *   its `Executing` to the event that shows it finished (ComfyUI's
 *   `progress_state`, the next node's `Executing`, or `Succeeded`), with
 *   `comfy.node_id`, `comfy.class_type`, `comfy.cached`, `comfy.duration_ms`
 *   and, for a node that reported steps, `comfy.steps` (the steps it did, over
 *   each of its progress bars) and `comfy.steps_per_second`. The rate is
 *   counted from the node's first step to its last, so the time before the
 *   first (a sampler loading its model) does not count. A cached node's span
 *   takes no time.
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
import { BigInt, Clock, Effect, Exit, Function, Option, Record, Ref, References, Stream, Tracer } from "effect"
import { RunEvent } from "./ComfySchema.ts"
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

// A node's span while it runs, and its progress so far: the steps of its
// bars before the one it shows now, and its first and last readings.
interface Running {
  readonly span: Tracer.Span
  readonly earlierSteps: number
  readonly bar: { readonly value: number; readonly max: number } | undefined
  readonly first: { readonly steps: number; readonly at: bigint } | undefined
  readonly lastAt: bigint
}

interface Tracking {
  readonly queueWait: Tracer.Span | undefined
  readonly running: Readonly<Record<string, Running>>
  // The node of the latest `Executing`, which a progress event without one is about.
  readonly current: string | undefined
}

const untracked: Tracking = { queueWait: undefined, running: {}, current: undefined }

// When an event arrived, as Effect times a span: zero when timing is off.
const now = Effect.flatMap(References.TracerTimingEnabled, (timing) =>
  timing ? Clock.currentTimeNanos : Effect.succeed(0n)
)

const stepsOf = (node: Running): number => node.earlierSteps + (node.bar?.value ?? 0)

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

// A progress reading. A bar of another length, or one that went back, is
// the node's next bar.
const read = (node: Running, value: number, max: number, at: bigint): Running => {
  const earlierSteps =
    node.bar !== undefined && (max !== node.bar.max || value < node.bar.value)
      ? node.earlierSteps + node.bar.value
      : node.earlierSteps
  return {
    ...node,
    earlierSteps,
    bar: { value, max },
    first: node.first ?? { steps: earlierSteps + value, at },
    lastAt: at
  }
}

const nodeSpan = (trace: Trace, id: string, cached: boolean): Effect.Effect<Tracer.Span> => {
  const classType = Option.map(
    trace.workflow === undefined ? Option.none() : nodeOf(trace.workflow, id),
    (node) => node.class_type
  )
  return Effect.makeSpan(
    Option.match(classType, { onNone: () => "comfy.node", onSome: (name) => `comfy.node.${name}` }),
    {
      parent: trace.run,
      attributes: {
        "comfy.node_id": id,
        "comfy.cached": cached,
        ...Option.match(classType, { onNone: () => ({}), onSome: (name) => ({ "comfy.class_type": name }) })
      }
    }
  )
}

// The prompt runs: it waits in the queue no more.
const started = (state: Tracking, at: bigint): Effect.Effect<Tracking> =>
  Effect.sync(() => {
    if (state.queueWait !== undefined) {
      endSpan(state.queueWait, at, Exit.void)
    }
    return { ...state, queueWait: undefined }
  })

const finished = Effect.fnUntraced(function* (state: Tracking, id: string, at: bigint) {
  const node = Record.get(state.running, id)
  if (Option.isNone(node)) {
    return state
  }
  yield* endNode(node.value, at, Exit.void)
  return {
    ...state,
    running: Record.remove(state.running, id),
    current: state.current === id ? undefined : state.current
  }
})

// ComfyUI runs one node at a time, so the one before has finished.
const executing = Effect.fnUntraced(function* (trace: Trace, state: Tracking, id: string, at: bigint) {
  const before = state.current === undefined || state.current === id ? state : yield* finished(state, state.current, at)
  if (Record.has(before.running, id)) {
    return { ...before, current: id }
  }
  const span = yield* nodeSpan(trace, id, false)
  const node: Running = { span, earlierSteps: 0, bar: undefined, first: undefined, lastAt: at }
  return { ...before, running: Record.set(before.running, id, node), current: id }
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

const progress = Effect.fnUntraced(function* (
  trace: Trace,
  state: Tracking,
  reading: { readonly node: string | null; readonly value: number; readonly max: number },
  at: bigint
) {
  const id = reading.node ?? state.current
  if (id === undefined) {
    return state
  }
  // A watch that began while the node ran saw no `Executing` for it.
  const open = Record.has(state.running, id) ? state : yield* executing(trace, state, id, at)
  const running = Record.modify(open.running, id, (node) => read(node, reading.value, reading.max, at))
  return { ...open, running: Option.getOrElse(running, () => open.running) }
})

const finishAll = (state: Tracking, ids: ReadonlyArray<string>, at: bigint): Effect.Effect<Tracking> =>
  Effect.reduce(
    ids,
    () => state,
    (left, id) => finished(left, id, at)
  )

const react = (trace: Trace, state: Tracking, event: RunEvent, at: bigint): Effect.Effect<Tracking> =>
  RunEvent.match(event, {
    Queued: ({ number }) =>
      Effect.flatMap(
        Effect.sync(() => trace.run.attribute("comfy.queue_number", number)),
        (): Effect.Effect<Tracking> =>
          state.queueWait === undefined
            ? Effect.map(
                Effect.makeSpan("comfy.queue_wait", {
                  parent: trace.run,
                  attributes: { "comfy.queue_number": number }
                }),
                (queueWait) => ({ ...state, queueWait })
              )
            : Effect.succeed(state)
      ),
    Started: () => started(state, at),
    Cached: ({ nodes }) => Effect.tap(started(state, at), () => cached(trace, nodes)),
    Executing: ({ node }) => Effect.flatMap(started(state, at), (running) => executing(trace, running, node, at)),
    Progress: (reading) => Effect.flatMap(started(state, at), (running) => progress(trace, running, reading, at)),
    // ComfyUI reports a node finished as soon as it is, the last one included.
    ProgressState: ({ nodes }) =>
      Effect.flatMap(started(state, at), (running) =>
        finishAll(running, Record.keys(Record.filter(nodes, (node) => node.state === "finished")), at)
      ),
    Preview: () => started(state, at),
    Executed: () => started(state, at),
    Succeeded: () =>
      Effect.flatMap(started(state, at), (running) => finishAll(running, Record.keys(running.running), at))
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
 * `comfy.queue_wait` while the prompt waits, and one `comfy.node.<class_type>`
 * for each node, as the module doc describes. The events pass through as
 * they are.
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
