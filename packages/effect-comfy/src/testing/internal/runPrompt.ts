/** How a prompt runs, node by node, and what ComfyUI tells its clients meanwhile. */
import { Array, type Duration, Effect, HashSet, Option, Record, Ref, Result, Stream, SubscriptionRef } from "effect"
import * as ComfySchema from "../../ComfySchema.ts"
import type * as ApiWorkflow from "../../workflow/ApiWorkflow.ts"
import * as AssetRoutes from "./assetRoutes.ts"
import { imageBytes } from "./fixtures.ts"
import { refPath } from "./folders.ts"
import { frame, previewFrame, progressEntry } from "./frames.ts"
import { classTypeOf, currentInputs, runOrder, workflowOf } from "./nodes.ts"
import { Outcome, type Played, type Step, type StoredFile } from "./outcome.ts"
import { broadcastStatus, sendTo } from "./sockets.ts"
import { type Job, type State, addToHistory } from "./state.ts"

// The moment every message of a prompt gives: in November 2025.
const timestamp = 1_764_000_000_000

const succeeded = { status_str: "success", completed: true }

const failed = { status_str: "error", completed: false }

// The time that a node or a step takes. One that takes none does not wait for a clock.
const works = (takes: Duration.Duration | undefined): Effect.Effect<void> =>
  takes === undefined ? Effect.void : Effect.sleep(takes)

// What a prompt writes as it starts: its files.
const writeFiles = (state: State, files: ReadonlyArray<StoredFile>) =>
  Ref.update(state.images, (images) =>
    Array.reduce(files, images, (all, stored) =>
      Option.match(refPath(stored.file), { onNone: () => all, onSome: (path) => Record.set(all, path, stored.bytes) })
    )
  )

// What a node writes as it runs: `imageBytes` for each file its output names
// that the fake has none for.
const writeOutput = (state: State, node: string, output: ComfySchema.NodeOutput) =>
  Ref.update(state.images, (images) =>
    Array.reduce(ComfySchema.filesOf({ [node]: output }), images, (all, ref) =>
      Option.match(
        Option.filter(refPath(ref), (path) => !Record.has(all, path)),
        { onNone: () => all, onSome: (path) => Record.set(all, path, imageBytes) }
      )
    )
  )

// The nodes of a prompt in the order ComfyUI comes to them, those it has
// cached apart from those that run: the nodes its outputs need, and those the
// outcome names. A prompt with no output node, which ComfyUI refuses, runs
// them all.
const nodesOf = (
  job: Job,
  workflow: ApiWorkflow.ApiWorkflow,
  outcome: Played
): readonly [cached: ReadonlyArray<string>, running: ReadonlyArray<string>] => {
  const stopsAt = Outcome.guards.Succeed(outcome) ? [] : [outcome.nodeId]
  const named = [...Record.keys(outcome.progress ?? {}), ...Record.keys(outcome.outputs ?? {}), ...stopsAt]
  const needed = HashSet.fromIterable([
    ...(Array.isReadonlyArrayNonEmpty(job.outputsToExecute)
      ? runOrder(workflow, job.outputsToExecute)
      : Record.keys(workflow)),
    ...named
  ])
  const all = Array.dedupe([...Array.filter(runOrder(workflow), (node) => HashSet.has(needed, node)), ...named])
  return Array.partition(
    Array.filter(all, (node) => !Array.contains(job.failedOutputs, node)),
    (node) =>
      Array.contains(outcome.cached ?? [], node) && !Array.contains(stopsAt, node)
        ? Result.succeed(node)
        : Result.fail(node)
  )
}

/**
 * ComfyUI's `execute_async`: the nodes of `job` run one at a time, as
 * `outcome` says, until one raises or the prompt is interrupted, and the
 * history keeps what they gave. ComfyUI checks for an interrupt as a node
 * starts, and as each step of its progress ends, before it tells anyone of the
 * step. `heldAt` is the node that waits, after its first step, until the test
 * calls `release` or the prompt is interrupted. Gives whether the prompt
 * succeeded.
 */
export const runPrompt = Effect.fnUntraced(function* (
  state: State,
  job: Job,
  outcome: Played,
  heldAt: Option.Option<string>
) {
  const { promptId } = job
  const workflow = workflowOf(job.prompt)
  const outputs = outcome.outputs ?? {}
  const [cached, running] = nodesOf(job, workflow, outcome)
  // The history's messages, the nodes in ComfyUI's progress registry as they
  // stand, what the output nodes gave, and the nodes that ran.
  const messages = yield* Ref.make<ReadonlyArray<readonly [string, unknown]>>([])
  const registry = yield* Ref.make<Readonly<Record<string, unknown>>>({})
  const shown = yield* Ref.make<Readonly<Record<string, ComfySchema.NodeOutput>>>({})
  const ran = yield* Ref.make<ReadonlyArray<string>>([])

  // As ComfyUI's `send_sync` does while the prompt runs, every message
  // carries the prompt's workflow metadata; the history keeps the data
  // without it. Its progress, previews and interrupt go to the prompt's
  // client, or to every client when it has none (`sid=None`). The rest
  // ComfyUI sends only to a client the prompt names.
  const sendOrBroadcast = (type: string, data: Record<string, unknown>) =>
    sendTo(state, job.clientId, frame(type, { ...job.workflow, ...data }))
  const send = (type: string, data: Record<string, unknown>) =>
    job.clientId === undefined ? Effect.void : sendOrBroadcast(type, data)
  // ComfyUI's `add_message`: kept for the history, and sent.
  const record = (type: string, data: Record<string, unknown>, deliver = send) =>
    Effect.andThen(
      Ref.update(messages, (all) => [...all, [type, data] as const]),
      deliver(type, data)
    )

  const showProgress = (node: string, value: number, max: number, phase: "running" | "finished") =>
    Effect.flatMap(
      Ref.updateAndGet(registry, (all) => Record.set(all, node, progressEntry(promptId, node, value, max, phase))),
      (nodes) => sendOrBroadcast("progress_state", { prompt_id: promptId, nodes })
    )

  // ComfyUI tells the prompt's client of a node that starts, and keeps the
  // node to tell that client again should it reconnect.
  const showStart = (node: string) =>
    job.clientId === undefined
      ? Effect.void
      : Effect.andThen(
          SubscriptionRef.update(state.prompts, (prompts) => ({ ...prompts, lastNode: Option.some(node) })),
          send("executing", { node, display_node: node, prompt_id: promptId })
        )

  // Tells the client what a node gave, if anything, and keeps it for the history.
  const showOutput = Effect.fnUntraced(function* (node: string) {
    const written = Record.get(outputs, node)
    if (Option.isSome(written)) {
      yield* writeOutput(state, node, written.value)
      const output = yield* AssetRoutes.registerOutput(state.assets, written.value, promptId)
      yield* Ref.update(shown, (all) => Record.set(all, node, output))
      yield* send("executed", { node, display_node: node, output, prompt_id: promptId })
    }
  })

  // A prompt stops at the node its outcome names, or where it finds that it
  // was interrupted: either ends it as a failure of the effect.
  const checkOutcome = (nodeId: string) =>
    !Outcome.guards.Succeed(outcome) && outcome.nodeId === nodeId ? Effect.fail(outcome) : Effect.void
  const checkInterrupt = (nodeId: string) =>
    Effect.flatMap(SubscriptionRef.get(state.prompts), ({ interrupted }) =>
      interrupted ? Effect.fail(Outcome.cases.Interrupt.make({ nodeId })) : Effect.void
    )

  // Waits for the test's `release`, or an interrupt asked for since the prompt
  // started, however early it came. When both have come, the interrupt wins,
  // as a node that checks for one before it finishes would see it.
  const hold = (node: string) =>
    SubscriptionRef.changes(state.prompts).pipe(
      Stream.takeUntil(({ interrupted, released }) => interrupted || released),
      Stream.runDrain,
      Effect.andThen(checkInterrupt(node))
    )

  const runStep = Effect.fnUntraced(function* (node: string, step: typeof Step.Type) {
    yield* works(step.takes)
    yield* checkInterrupt(node)
    yield* showProgress(node, step.value, step.max, "running")
    if (step.preview !== undefined) {
      yield* sendTo(state, job.clientId, previewFrame(promptId, node, job.workflow, step.preview))
    }
    yield* sendOrBroadcast("progress", { value: step.value, max: step.max, prompt_id: promptId, node })
  })

  const runNode = Effect.fnUntraced(function* (node: string) {
    yield* showProgress(node, 0, 1, "running")
    yield* showStart(node)
    yield* checkInterrupt(node)
    yield* works(Option.getOrUndefined(Record.get(outcome.takes ?? {}, node)))
    const steps = Option.getOrElse(Record.get(outcome.progress ?? {}, node), () => [])
    yield* Effect.forEach(
      steps,
      (step, index) =>
        Effect.andThen(runStep(node, step), index === 0 && Option.contains(heldAt, node) ? hold(node) : Effect.void),
      { discard: true }
    )
    yield* checkOutcome(node)
    yield* showOutput(node)
    // ComfyUI finishes a node's progress at its `max`.
    const max = Option.match(Array.last(steps), { onNone: () => 1, onSome: (step) => step.max })
    yield* showProgress(node, max, max, "finished")
    yield* Ref.update(ran, (before) => [...before, node])
  })

  // ComfyUI finishes the output nodes it has cached first, and looks at no
  // other cached node.
  const showCached = Effect.fnUntraced(function* (node: string) {
    if (Record.has(outputs, node)) {
      yield* showOutput(node)
    } else if (Array.contains(job.outputsToExecute, node)) {
      yield* send("executed", { node, display_node: node, output: null, prompt_id: promptId })
    } else {
      return
    }
    yield* showProgress(node, 1, 1, "finished")
  })

  // What ComfyUI says of the node a prompt stopped at.
  const stopped = (nodeId: string) =>
    Effect.map(Ref.get(ran), (executed) => ({
      prompt_id: promptId,
      node_id: nodeId,
      node_type: classTypeOf(workflow, nodeId),
      executed,
      timestamp
    }))

  yield* writeFiles(state, outcome.files ?? [])
  yield* record("execution_start", { prompt_id: promptId, timestamp })
  yield* record("execution_cached", { nodes: cached, prompt_id: promptId, timestamp })
  yield* Effect.forEach(cached, (node) => showCached(node), { discard: true })
  const status = yield* Effect.forEach(running, (node) => runNode(node), { discard: true }).pipe(
    Effect.andThen(record("execution_success", { prompt_id: promptId, timestamp })),
    Effect.as(succeeded),
    Effect.catchTags({
      Fail: (failure) =>
        Effect.flatMap(stopped(failure.nodeId), (data) =>
          record("execution_error", {
            ...data,
            // ComfyUI's tips would follow the line break.
            exception_message: `${failure.message}\n`,
            exception_type: failure.exceptionType,
            traceback: failure.traceback ?? [],
            current_inputs: currentInputs(workflow, failure.nodeId),
            current_outputs: Record.keys(workflow)
          })
        ).pipe(Effect.as(failed)),
      Interrupt: ({ nodeId }) =>
        Effect.flatMap(stopped(nodeId), (data) =>
          record("execution_interrupted", data, (type, sent) => sendOrBroadcast(type, sent))
        ).pipe(Effect.as(failed))
    })
  )

  // `execute_async` forgets the node as it ends, then `task_done` writes the
  // history (the outputs, and where each came from) and updates the queue,
  // then the worker tells the client the prompt is over.
  const kept = yield* Ref.get(shown)
  const entry = {
    job,
    outputs: kept,
    status: { ...status, messages: yield* Ref.get(messages) },
    meta: Record.map(kept, (_, node) => ({
      node_id: node,
      display_node: node,
      parent_node: null,
      real_node_id: node
    }))
  }
  yield* SubscriptionRef.update(state.prompts, (prompts) => ({
    ...prompts,
    running: [],
    lastNode: Option.none(),
    history: addToHistory(prompts.history, promptId, entry)
  }))
  yield* broadcastStatus(state)
  yield* send("executing", { node: null, prompt_id: promptId })
  return status.completed
})
