/**
 * Records a run as it streams. `record` passes the events of a `Run`, a
 * `RunTemplate` or a `WatchPrompt` on as they are, and keeps a `RunRecord` of
 * them in `RunRecords`. It is opt in: a stream it is not given leaves no
 * record, whoever runs it.
 *
 * ```ts
 * comfy("Run", { workflow }).pipe(RunRecorder.record({ workflow, comfy }))
 * ```
 *
 * The record is written in the background when the run starts, when ComfyUI
 * has queued it, about once a second while something happens, every few
 * seconds while nothing does, and at the end. So a run that hangs, or whose
 * program is killed, leaves one that says how far it got.
 *
 * Recording never fails the stream or changes it. When a record cannot be
 * written (a full disk, a folder that is read-only), the run goes on, and the
 * reason goes to Effect's log at the debug level. The end of the stream waits
 * for the last write, but no longer than a second.
 *
 * @since 0.0.7
 */
import { Array, Cache, Clock, DateTime, Effect, Fiber, Function, Predicate, Queue, Ref, Stream, String } from "effect"
import { Hex } from "effect/encoding"
import type { ComfyClient } from "../ComfyClient.ts"
import { type PromptId, RunEvent } from "../ComfySchema.ts"
import { secureRandom } from "../internal/random.ts"
import type { ApiWorkflow } from "../workflow/ApiWorkflow.ts"
import * as Following from "./internal/following.ts"
import * as Hiding from "./internal/hiding.ts"
import * as RunRecord from "./RunRecord.ts"
import { RunRecords } from "./RunRecords.ts"

/**
 * What `record` is told about the run besides its events. Each may be left
 * out, and is not in the record then.
 *
 * - `workflow`: what the prompt runs, in the API format. A `RunTemplate` run
 *   with `withWorkflow` tells it itself.
 * - `outputs`: the ids of the output nodes that you ask for, as for `Run`, when it
 *   is only some of them. The run tells them itself once ComfyUI has queued it. One
 *   that never gets that far would look as if it was for all of them, and safe to
 *   send again while another makes the same.
 * - `promptId`: the prompt's id, when you watch it with `WatchPrompt`, or chose it
 *   for the `Run` and may have sent it before. ComfyUI can have the prompt from then,
 *   which nobody can tell without the id when a run never gets an answer: it would
 *   look as if it was never queued, and safe to send again. Leave out one that is
 *   new, such as from `randomPromptId`. The record has it anyway once ComfyUI has
 *   the prompt, and `RunHistory` doesn't suspect an earlier try.
 * - `source`: where the workflow came from. Give a template of the gallery its
 *   name alone only when ComfyUI ships it, since that name is shown.
 * - `url`, `backend`: the address of the ComfyUI, or of the host, and the
 *   backend of the host that the run is pinned to. Without them `RunHistory`
 *   takes two ComfyUIs with the same GPU for one. When you send a prompt to both
 *   under one id, it can look safe to send again while one of them still makes it.
 * - `comfy`: the client that runs it, to ask ComfyUI for its version and
 *   devices while the run goes on. Without it `RunHistory` can't say why the run
 *   failed or took long, since the GPU isn't known. And when ComfyUI doesn't
 *   answer, it can't tell whether it got the workflow before that.
 *
 * @since 0.0.7
 * @category models
 */
export interface Options {
  readonly workflow?: ApiWorkflow | undefined
  readonly outputs?: ReadonlyArray<string> | undefined
  readonly promptId?: PromptId | undefined
  readonly source?: RunRecord.Source | undefined
  readonly url?: string | undefined
  readonly backend?: string | undefined
  readonly comfy?: ComfyClient["Service"] | undefined
}

// What a write of the record is made from.
interface State {
  readonly following: Following.Following
  readonly server: RunRecord.Server
  // The run ended and nothing more will be known, so the next write is the last.
  readonly isLast: boolean
}

interface Recording {
  readonly at: Effect.Effect<number>
  readonly state: Ref.Ref<State>
  // Asks for a write without waiting for the next second.
  readonly now: Queue.Queue<void>
  readonly writer: Fiber.Fiber<void>
  // Asks ComfyUI which of its starts this is, and what was asked last.
  readonly askStart: Effect.Effect<void>
  readonly asking: Ref.Ref<Fiber.Fiber<void>>
}

type Found = (server: RunRecord.Server) => Effect.Effect<void>

const startOf = (comfy: ComfyClient["Service"], found: Found) =>
  Effect.flatMap(comfy("GetFeatures"), ({ server_boot_id: bootId }) =>
    found(Predicate.isString(bootId) ? { bootId, answered: undefined } : { bootId: undefined, answered: true })
  )

const describeServer = Effect.fnUntraced(function* (comfy: ComfyClient["Service"], found: Found) {
  const stats = comfy("GetSystemStats").pipe(
    Effect.flatMap(({ devices, system }) =>
      found({
        comfyui: system.comfyui_version,
        pytorch: system.pytorch_version,
        python: system.python_version,
        os: system.os,
        devices: Array.map(devices, ({ name, vram_total: vramTotal }) => ({ name, vramTotal }))
      })
    ),
    // A host with several backends asks which of them is meant, so it is there and can pass the run on. Other errors
    // can come from what stands in front of a ComfyUI that is off: a proxy, a tunnel or a page to sign in.
    Effect.catchIf(
      ({ status }) => status === 400,
      () => found({ answered: true })
    )
  )
  const start = startOf(comfy, found)
  const answers = yield* Effect.all([Effect.isSuccess(stats), Effect.isSuccess(start)], { concurrency: 2 })
  if (!Array.contains(answers, true)) {
    yield* found({ answered: false })
  }
})

const newId = Effect.fnUntraced(function* (startedAt: DateTime.Utc) {
  const random = yield* secureRandom
  const digits = Hex.encode(yield* random.randomBytes(3))
  const [day, time = ""] = String.split(DateTime.formatIso(startedAt), "T")
  return RunRecord.RunId.make(`${String.replace(day, /\D/g, "")}-${String.replace(time, /\D/g, "")}-${digits}`)
})

const secondMs = 1_000

const notWritten = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.catchCause(effect, (cause) => Effect.logDebug("A run record was not written", cause))

// A workflow is far larger than the rest of its record, and is hidden only once.
const hiddenOnce = (mark: Hiding.Mark) =>
  Effect.map(
    Cache.make({ capacity: 1, lookup: (workflow: ApiWorkflow) => Hiding.workflow(mark, workflow) }),
    (hidden) => (workflow: ApiWorkflow) => Cache.get(hidden, workflow)
  )

// Writes the record until the run has ended. Each write is done before the
// next begins, so an older one never replaces a newer one.
const keepWriting = Effect.fnUntraced(function* (
  options: Options,
  startedAt: DateTime.Utc,
  { now, state }: Pick<Recording, "now" | "state">
) {
  const records = yield* RunRecords
  const id = yield* newId(startedAt)
  const { id: key, mark } = yield* records.marker
  const { backend, source, url } = options
  const address = url === undefined ? undefined : Hiding.address(url)
  const shownSource =
    source === undefined ? undefined : { kind: source.kind, name: yield* Hiding.sourceName(mark, source) }
  const hideWorkflow = yield* hiddenOnce(mark)
  const write = Effect.fnUntraced(
    function* ({ following, server }: State) {
      const { workflow } = following.tracker
      yield* records.save({
        version: 1,
        id,
        startedAt,
        writtenAt: yield* DateTime.now,
        key,
        source: shownSource,
        server: { url: address, backend, ...server },
        workflow: workflow === undefined ? undefined : yield* hideWorkflow(workflow),
        ...(yield* Following.written(mark, following))
      })
    },
    // The next write may go through: a full disk can have room again.
    notWritten
  )
  // A second later when something has happened, and otherwise the heartbeat.
  const idle = (written: State) =>
    Effect.repeat(Effect.andThen(Effect.sleep(secondMs), Ref.get(state)), {
      until: (current) => current !== written,
      times: RunRecord.heartbeatMs / secondMs - 1
    })

  let current = yield* Ref.get(state)
  yield* write(current)
  const pruning = yield* Effect.forkChild(
    Effect.catchCause(records.prune, (cause) => Effect.logDebug("Old run records were not removed", cause))
  )
  while (!current.isLast) {
    yield* Effect.raceFirst(Queue.take(now), idle(current))
    current = yield* Ref.get(state)
    yield* write(current)
  }
  yield* Fiber.join(pruning)
}, notWritten)

const begin = Effect.fnUntraced(function* (options: Options) {
  const startedAt = yield* DateTime.now
  const started = yield* Clock.monotonicTimeNanos
  const state = yield* Ref.make<State>({ following: Following.start(options), server: {}, isLast: false })
  const now = yield* Queue.sliding<void>(1)
  // Detached, since the last write comes after the stream has ended.
  const writer = yield* Effect.forkDetach(keepWriting(options, startedAt, { now, state }))
  const { comfy } = options
  const found: Found = (server) =>
    Ref.update(state, (before) => ({ ...before, server: { ...before.server, ...server } }))
  const recording: Recording = {
    at: Effect.map(Clock.monotonicTimeNanos, (at) => globalThis.Number(at - started) / 1_000_000),
    state,
    now,
    writer,
    askStart: comfy === undefined ? Effect.void : Effect.ignore(startOf(comfy, (server) => found(server))),
    asking: yield* Ref.make(
      yield* Effect.forkDetach(comfy === undefined ? Effect.void : describeServer(comfy, (server) => found(server)))
    )
  }
  return recording
})

// ComfyUI can have been started again since it was asked: while the run waited to send its prompt, or tried again. An
// answer that is still out will tell.
const askAgain = Effect.fnUntraced(function* ({ askStart, asking }: Recording) {
  const last = yield* Ref.get(asking)
  if (last.pollUnsafe() !== undefined) {
    yield* Ref.set(asking, yield* Effect.forkDetach(askStart))
  }
})

const update = (
  { at, state }: Recording,
  change: (before: Following.Following, at: number) => Following.Following
): Effect.Effect<void> =>
  Effect.flatMap(at, (ms) => Ref.update(state, (before) => ({ ...before, following: change(before.following, ms) })))

const writeSoon = ({ now }: Recording) => Queue.offer(now, undefined)

const observe = Effect.fnUntraced(function* (recording: Recording, event: RunEvent) {
  yield* update(recording, (before, at) => Following.observe(before, event, at))
  if (RunEvent.guards.Queued(event)) {
    yield* askAgain(recording)
  }
  // What a killed program should at least have written.
  if (RunEvent.guards.Queued(event) || RunEvent.guards.Succeeded(event)) {
    yield* writeSoon(recording)
  }
})

const end = Effect.fnUntraced(function* (recording: Recording, how: Following.End) {
  yield* update(recording, (before, at) => Following.end(before, how, at))
  yield* writeSoon(recording)
})

// Waits for `fiber` no longer than `ms`. One that is stuck, as a write to a
// folder of a lost network is, is left behind.
const settled = (fiber: Fiber.Fiber<void>, ms: number) =>
  Effect.andThen(
    Effect.timeoutOption(Effect.interruptible(Fiber.await(fiber)), ms),
    Effect.sync(() => fiber.interruptUnsafe())
  )

const finish = Effect.fnUntraced(function* (recording: Recording) {
  // Whoever follows the run stopped, unless its end is known already.
  yield* end(recording, Following.End.Stopped())
  yield* settled(yield* Ref.get(recording.asking), 250)
  if ((yield* Ref.get(recording.state)).server.answered === false) {
    yield* askAgain(recording)
    yield* settled(yield* Ref.get(recording.asking), 250)
  }
  yield* Ref.update(recording.state, (before) => ({ ...before, isLast: true }))
  yield* writeSoon(recording)
  yield* settled(recording.writer, secondMs)
})

const recorded = <E, R>(
  self: Stream.Stream<RunEvent, E, R>,
  options: Options
): Stream.Stream<RunEvent, E, R | RunRecords> =>
  Stream.unwrap(
    Effect.map(
      Effect.acquireRelease(begin(options), (made) => finish(made)),
      (recording) =>
        self.pipe(
          Stream.tap((event) => observe(recording, event)),
          Stream.tapCause((cause) => end(recording, Following.End.Error({ cause })))
        )
    )
  )

/**
 * Keeps a record of a run as it streams, as the module doc describes. The
 * events pass through as they are, and so does an error.
 *
 * **Example** (Recording a run and reading what it left)
 *
 * ```ts import.meta.vitest
 * import { NodeServices } from "@effect/platform-node"
 * import { Effect, FileSystem, Layer, Stream } from "effect"
 * import { ComfyClient } from "effect-comfy"
 * import { RunRecorder, RunRecords } from "effect-comfy/records"
 * import { FakeComfy, Samples } from "effect-comfy/testing"
 *
 * const workflow = Samples.txt2img
 * const program = Effect.gen(function* () {
 *   const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped()
 *   return yield* Effect.gen(function* () {
 *     const comfy = yield* ComfyClient.ComfyClient
 *     yield* Stream.runDrain(comfy("Run", { workflow }).pipe(RunRecorder.record({ workflow, comfy })))
 *     return yield* (yield* RunRecords.RunRecords).find("last")
 *   }).pipe(Effect.provide(RunRecords.layerWith({ directory })))
 * })
 * const record = await Effect.runPromise(
 *   program.pipe(Effect.scoped, Effect.provide(Layer.merge(FakeComfy.layerClient, NodeServices.layer)))
 * )
 *
 * record.outcome?._tag // => "Succeeded"
 * record.workflow?.["3"]?.inputs.sampler_name // => "euler"
 * ```
 *
 * @since 0.0.7
 * @category recording
 */
export const record: {
  (options: Options): <E, R>(self: Stream.Stream<RunEvent, E, R>) => Stream.Stream<RunEvent, E, R | RunRecords>
  <E, R>(self: Stream.Stream<RunEvent, E, R>, options: Options): Stream.Stream<RunEvent, E, R | RunRecords>
} = Function.dual(
  2,
  <E, R>(self: Stream.Stream<RunEvent, E, R>, options: Options): Stream.Stream<RunEvent, E, R | RunRecords> =>
    recorded(self, options)
)
