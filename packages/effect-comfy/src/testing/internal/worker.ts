/** How a prompt runs, and what ComfyUI tells its clients meanwhile. */
import { Array, type Duration, Effect, HashSet, Option, Record, Ref, Result, Stream, SubscriptionRef } from "effect"
import * as ComfySchema from "../../ComfySchema.ts"
import * as AssetRoutes from "./assetRoutes.ts"
import * as Python from "./python.ts"
import { toJson } from "./answers.ts"
import { imageBytes, outputImage, previewBytes } from "./fixtures.ts"
import { refPath } from "./folders.ts"
import { frame, previewFrame, progressEntry, statusFrame } from "./frames.ts"
import { classTypeOf, currentInputs, decodeObject, runOrder } from "./nodes.ts"
import { Outcome, type Played, type StoredFile } from "./outcome.ts"
import { picks } from "./scenarios.ts"
import { sendTo } from "./sockets.ts"
import { type Job, type Prompts, type State, addToHistory, remainingIn } from "./state.ts"

// The time that a node or a step takes. One that takes none does not wait for a clock.
const works = (takes: Duration.Duration | undefined): Effect.Effect<void> =>
  takes === undefined ? Effect.void : Effect.sleep(takes)

interface StoredError {
  readonly node_id: string
  readonly node_type: string
  readonly exception_type: string
  readonly exception_message: string
  readonly traceback: ReadonlyArray<string>
  readonly current_inputs: Record<string, unknown>
  readonly current_outputs: Record<string, unknown>
}

const succeededStatus = { status_str: "success", completed: true }

const failedStatus = { status_str: "error", completed: false }

// What a played prompt writes as it starts: its files.
const writeFiles = (state: State, files: ReadonlyArray<StoredFile>) =>
  Ref.update(state.images, (images) =>
    Array.reduce(files, images, (all, stored) =>
      Option.match(refPath(stored.file), { onNone: () => all, onSome: (path) => Record.set(all, path, stored.bytes) })
    )
  )

// What a node of a played prompt writes as it runs: `imageBytes` for each file
// its output names that the fake has none for.
const writeOutput = (state: State, node: string, output: ComfySchema.NodeOutput) =>
  Ref.update(state.images, (images) =>
    Array.reduce(ComfySchema.filesOf({ [node]: output }), images, (all, ref) =>
      Option.match(
        Option.filter(refPath(ref), (path) => !Record.has(all, path)),
        { onNone: () => all, onSome: (path) => Record.set(all, path, imageBytes) }
      )
    )
  )

/** ComfyUI's prompt worker, which runs the prompts of `state` one at a time until the scope closes. */
export const startWorker = Effect.fnUntraced(function* (state: State) {
  const broadcastStatus = Effect.flatMap(SubscriptionRef.get(state.prompts), (prompts) =>
    sendTo(state, undefined, statusFrame(remainingIn(prompts)))
  )

  // Whether the running prompt ends interrupted (true) or released (false):
  // it waits for either, and an interrupt asked for since it started counts
  // however early it came. When both have come, the interrupt wins, as a
  // node that checks for one before it finishes would see it.
  const busy = SubscriptionRef.changes(state.prompts).pipe(
    Stream.filter((prompts) => prompts.interrupted || prompts.released),
    Stream.runHead,
    Effect.map((found) => Option.exists(found, (prompts) => prompts.interrupted))
  )

  // `PromptQueue.get`: the worker takes the least pending prompt, first in
  // the heap, and runs it, unless it is a `Waits` prompt the test has not
  // released. As the prompt starts, ComfyUI forgets any interrupt asked for
  // before (`execute_async`).
  const take = SubscriptionRef.modifySome(
    state.prompts,
    (prompts): readonly [Option.Option<Job>, Option.Option<Prompts>] => {
      const held = Option.exists(
        Array.head(prompts.pending.items),
        (job) => !prompts.released && picks(job.scenarios, "Waits")
      )
      return Option.match(held ? Option.none() : Python.pop(prompts.pending), {
        onNone: () => [Option.none(), Option.none()],
        onSome: ([job, pending]) => [
          Option.some(job),
          Option.some({ ...prompts, pending, running: [job], interrupted: false, lastNode: Option.none() })
        ]
      })
    }
  )

  // ComfyUI's prompt worker (main.py `prompt_worker`), one prompt at a time.
  const runJob = Effect.fnUntraced(function* (job: Job) {
    const { promptId } = job
    const timestamp = 1_764_000_000_000
    // As ComfyUI's `send_sync` does while the prompt runs, every message
    // carries the prompt's workflow metadata; the history keeps the data
    // without it. Its progress, previews and interrupt go to the prompt's
    // client, or to every client when it has none (`sid=None`). The rest
    // ComfyUI sends only to a client the prompt names.
    const sendOrBroadcast = (type: string, data: Record<string, unknown>) =>
      sendTo(state, job.clientId, frame(type, { ...job.workflow, ...data }))
    const send = (type: string, data: Record<string, unknown>) =>
      job.clientId === undefined ? Effect.void : sendOrBroadcast(type, data)
    const messages = yield* Ref.make<ReadonlyArray<readonly [string, unknown]>>([])
    // ComfyUI's `add_message`: kept for the history, and sent.
    const record = (type: string, data: Record<string, unknown>, deliver = send) =>
      Effect.andThen(
        Ref.update(messages, (all) => [...all, [type, data] as const]),
        deliver(type, data)
      )
    // ComfyUI's progress registry: each node that started, as it stands.
    const started = yield* Ref.make<Readonly<Record<string, unknown>>>({})
    const showProgress = (node: string, value: number, max: number, phase: "running" | "finished") =>
      Effect.flatMap(
        Ref.updateAndGet(started, (all) => Record.set(all, node, progressEntry(promptId, node, value, max, phase))),
        (all) => sendOrBroadcast("progress_state", { prompt_id: promptId, nodes: all })
      )
    // A node starts: ComfyUI tells the prompt's client, and keeps the node to
    // tell that client again should it reconnect.
    const executing = (node: string) =>
      job.clientId === undefined
        ? Effect.void
        : Effect.andThen(
            SubscriptionRef.update(state.prompts, (prompts) => ({ ...prompts, lastNode: Option.some(node) })),
            send("executing", { node, display_node: node, prompt_id: promptId })
          )
    const save = AssetRoutes.registerOutput(state.assets, { images: [outputImage] }, promptId)

    // `execute_async` forgets the node as it ends, then `task_done` writes
    // the history and updates the queue, then the worker tells the client
    // the prompt is over.
    const finish = Effect.fnUntraced(function* (
      outputs: Record<string, unknown>,
      status: { readonly status_str: string; readonly completed: boolean },
      meta: Record<string, unknown> = {}
    ) {
      const sent = yield* Ref.get(messages)
      yield* SubscriptionRef.update(state.prompts, (prompts) => ({
        ...prompts,
        running: [],
        lastNode: Option.none(),
        history: addToHistory(prompts.history, promptId, {
          job,
          outputs,
          status: { ...status, messages: sent },
          meta
        })
      }))
      yield* broadcastStatus
      yield* send("executing", { node: null, prompt_id: promptId })
    })

    // A prompt `onPrompt` gave an outcome: its nodes run one at a time, as
    // ComfyUI's `execute_async` runs them, until one fails or the prompt is
    // interrupted. ComfyUI checks for an interrupt as a node starts, and as
    // each step of its progress ends, before it tells anyone of the step.
    const play = Effect.fnUntraced(function* (outcome: Played) {
      const workflow = Option.getOrElse(decodeObject(job.prompt), () => ({}))
      const outputs = outcome.outputs ?? {}
      const progress = outcome.progress ?? {}
      const stopsAt = Outcome.guards.Succeed(outcome) ? Option.none<string>() : Option.some(outcome.nodeId)
      const named = [...Record.keys(progress), ...Record.keys(outputs), ...Option.toArray(stopsAt)]
      // The nodes ComfyUI runs, and those the outcome names; a prompt with
      // no output node, which ComfyUI refuses, runs them all.
      const needed = HashSet.fromIterable([
        ...(Array.isReadonlyArrayNonEmpty(job.outputsToExecute)
          ? runOrder(workflow, job.outputsToExecute)
          : Record.keys(workflow)),
        ...named
      ])
      const [cached, nodes] = Array.partition(
        Array.filter(
          Array.dedupe([...Array.filter(runOrder(workflow), (node) => HashSet.has(needed, node)), ...named]),
          (node) => !Array.contains(job.failedOutputs, node)
        ),
        (node) =>
          Array.contains(outcome.cached ?? [], node) && !Option.contains(stopsAt, node)
            ? Result.succeed(node)
            : Result.fail(node)
      )
      const ran = yield* Ref.make<ReadonlyArray<string>>([])
      const shown = yield* Ref.make<Readonly<Record<string, ComfySchema.NodeOutput>>>({})
      const interrupted = Effect.map(SubscriptionRef.get(state.prompts), (prompts) => prompts.interrupted)
      // The history keeps the outputs of the nodes that finished, and where each came from.
      const end = (status: { readonly status_str: string; readonly completed: boolean }) =>
        Effect.flatMap(Ref.get(shown), (sent) => {
          const kept = Record.getSomes(Record.map(outputs, (_, node) => Record.get(sent, node)))
          return finish(
            kept,
            status,
            Record.map(kept, (_, node) => ({
              node_id: node,
              display_node: node,
              parent_node: null,
              real_node_id: node
            }))
          )
        })
      const interrupt = (node: string) =>
        Effect.gen(function* () {
          yield* record(
            "execution_interrupted",
            {
              prompt_id: promptId,
              node_id: node,
              node_type: classTypeOf(workflow, node),
              executed: yield* Ref.get(ran),
              timestamp
            },
            (type, data) => sendOrBroadcast(type, data)
          )
          yield* end(failedStatus)
        })

      // Tells the client what a node put out, if anything, and keeps it for the history.
      const showOutput = Effect.fnUntraced(function* (node: string) {
        const written = Record.get(outputs, node)
        if (Option.isSome(written)) {
          yield* writeOutput(state, node, written.value)
          const output = yield* AssetRoutes.registerOutput(state.assets, written.value, promptId)
          yield* Ref.update(shown, (all) => Record.set(all, node, output))
          yield* send("executed", { node, display_node: node, output, prompt_id: promptId })
        }
      })

      yield* writeFiles(state, outcome.files ?? [])
      yield* record("execution_start", { prompt_id: promptId, timestamp })
      yield* record("execution_cached", { nodes: cached, prompt_id: promptId, timestamp })
      // ComfyUI finishes the output nodes it has cached first, and looks at no other cached node.
      const isTold = (node: string) => Record.has(outputs, node) || Array.contains(job.outputsToExecute, node)
      for (const node of Array.filter(cached, (each) => isTold(each))) {
        yield* Record.has(outputs, node)
          ? showOutput(node)
          : send("executed", { node, display_node: node, output: null, prompt_id: promptId })
        yield* showProgress(node, 1, 1, "finished")
      }
      for (const node of nodes) {
        yield* showProgress(node, 0, 1, "running")
        yield* executing(node)
        if (yield* interrupted) {
          yield* interrupt(node)
          return
        }
        yield* works(Option.getOrUndefined(Record.get(outcome.takes ?? {}, node)))
        const steps = Option.getOrElse(Record.get(progress, node), () => [])
        for (const step of steps) {
          yield* works(step.takes)
          if (yield* interrupted) {
            yield* interrupt(node)
            return
          }
          yield* showProgress(node, step.value, step.max, "running")
          if (step.preview !== undefined) {
            yield* sendTo(state, job.clientId, previewFrame(promptId, node, job.workflow, step.preview))
          }
          yield* sendOrBroadcast("progress", { value: step.value, max: step.max, prompt_id: promptId, node })
        }
        if (Outcome.guards.Interrupt(outcome) && outcome.nodeId === node) {
          yield* interrupt(node)
          return
        }
        if (Outcome.guards.Fail(outcome) && outcome.nodeId === node) {
          yield* record("execution_error", {
            prompt_id: promptId,
            node_id: node,
            node_type: classTypeOf(workflow, node),
            executed: yield* Ref.get(ran),
            // ComfyUI's tips would follow the line break.
            exception_message: `${outcome.message}\n`,
            exception_type: outcome.exceptionType,
            traceback: outcome.traceback ?? [],
            current_inputs: currentInputs(workflow, node),
            current_outputs: Record.keys(workflow),
            timestamp
          })
          yield* end(failedStatus)
          return
        }
        yield* showOutput(node)
        // ComfyUI finishes a node's progress at its `max`.
        const max = Option.match(Array.last(steps), { onNone: () => 1, onSome: (step) => step.max })
        yield* showProgress(node, max, max, "finished")
        yield* Ref.update(ran, (before) => [...before, node])
      }
      yield* record("execution_success", { prompt_id: promptId, timestamp })
      yield* end(succeededStatus)
    })

    if (Option.isSome(job.played)) {
      yield* play(job.played.value)
      return
    }
    yield* record("execution_start", { prompt_id: promptId, timestamp })
    // A prompt that ran before is cached whole: ComfyUI runs nothing and
    // sends the outputs it kept.
    const key = toJson(job.prompt)
    if (yield* Ref.getAndSet(state.freed, false)) {
      yield* Ref.set(state.succeeded, HashSet.empty())
    }
    if (HashSet.has(yield* Ref.get(state.succeeded), key)) {
      const nodes = Option.match(decodeObject(job.prompt), { onNone: () => [], onSome: (all) => Record.keys(all) })
      yield* record("execution_cached", { nodes, prompt_id: promptId, timestamp })
      const output = yield* save
      yield* send("executed", { node: "9", display_node: "9", output, prompt_id: promptId })
      yield* sendOrBroadcast("progress_state", {
        prompt_id: promptId,
        nodes: { "9": progressEntry(promptId, "9", 1, 1, "finished") }
      })
      yield* record("execution_success", { prompt_id: promptId, timestamp })
      yield* finish({ "9": output }, succeededStatus)
      return
    }
    yield* record("execution_cached", { nodes: ["4"], prompt_id: promptId, timestamp })
    yield* showProgress("3", 0, 1, "running")
    yield* executing("3")

    if (picks(job.scenarios, "Fails")) {
      const err: StoredError = {
        node_id: "3",
        node_type: "KSampler",
        exception_message: "CUDA out of memory\n",
        exception_type: "torch.OutOfMemoryError",
        traceback: ["  File ...\n"],
        current_inputs: {},
        current_outputs: {}
      }
      yield* record("execution_error", {
        prompt_id: promptId,
        ...err,
        executed: ["4"],
        timestamp
      })
      yield* finish({}, failedStatus)
      return
    }
    yield* showProgress("3", 1, 2, "running")
    yield* sendOrBroadcast("progress", { value: 1, max: 2, prompt_id: promptId, node: "3" })

    if (picks(job.scenarios, "Interrupted") || (picks(job.scenarios, "Busy") && (yield* busy))) {
      yield* record(
        "execution_interrupted",
        { prompt_id: promptId, node_id: "3", node_type: "KSampler", executed: ["4"], timestamp },
        (type, data) => sendOrBroadcast(type, data)
      )
      yield* finish({}, failedStatus)
      return
    }
    yield* showProgress("3", 2, 2, "running")
    yield* sendTo(
      state,
      job.clientId,
      previewFrame(promptId, "3", job.workflow, { format: "jpeg", image: previewBytes })
    )
    yield* sendOrBroadcast("progress", { value: 2, max: 2, prompt_id: promptId, node: "3" })
    yield* showProgress("3", 2, 2, "finished")
    yield* showProgress("9", 0, 1, "running")
    yield* executing("9")
    const output = yield* save
    yield* send("executed", { node: "9", display_node: "9", output, prompt_id: promptId })
    yield* showProgress("9", 1, 1, "finished")
    yield* record("execution_success", { prompt_id: promptId, timestamp })
    yield* Ref.update(state.succeeded, (keys) => HashSet.add(keys, key))
    yield* finish({ "9": output }, succeededStatus)
  })

  // The worker tries to take a prompt each time the queue changes, so one
  // that is queued, deleted or released starts when the worker is free.
  // Changes while a prompt runs wait their turn, then find the queue as it is.
  yield* Effect.forkScoped(
    Stream.runForEach(SubscriptionRef.changes(state.prompts), () =>
      Effect.flatMap(take, (job) =>
        Option.match(job, {
          onNone: () => Effect.void,
          // `get` tells every client the queue changed, as `put` did.
          onSome: (next) => Effect.andThen(broadcastStatus, runJob(next))
        })
      )
    )
  )
})
