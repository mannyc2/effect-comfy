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
import { Array, Clock, DateTime, Effect, Fiber, Function, Predicate, Queue, Ref, Stream, String } from "effect"
import { Hex } from "effect/encoding"
import type { ComfyClient } from "../ComfyClient.ts"
import { RunEvent } from "../ComfySchema.ts"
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
 * - `source`: where the workflow came from. Give a template of the gallery its
 *   name alone only when ComfyUI ships it, since that name is shown.
 * - `url`, `backend`: the address of the ComfyUI, or of the host, and the
 *   backend of the host that the run is pinned to.
 * - `comfy`: the client that runs it, to ask ComfyUI for its version and
 *   devices while the run goes on.
 * - `id`: the id of the record, from `newId`, to know it before the run starts.
 *   When there is a record with that id already, it stays as it is, this run
 *   leaves none, and Effect's log warns of it. So each run needs an id of its
 *   own, also one that is started again or followed on with `WatchPrompt`.
 *
 * @since 0.0.7
 * @category models
 */
export interface Options {
  readonly workflow?: ApiWorkflow | undefined
  readonly source?: RunRecord.Source | undefined
  readonly url?: string | undefined
  readonly backend?: string | undefined
  readonly comfy?: ComfyClient["Service"] | undefined
  readonly id?: RunRecord.RunId | undefined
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
  readonly server: Fiber.Fiber<void>
}

const describeServer = Effect.fnUntraced(function* (
  comfy: ComfyClient["Service"],
  found: (server: RunRecord.Server) => Effect.Effect<void>
) {
  const stats = Effect.flatMap(comfy("GetSystemStats"), ({ devices, system }) =>
    found({
      comfyui: system.comfyui_version,
      pytorch: system.pytorch_version,
      python: system.python_version,
      os: system.os,
      devices: Array.map(devices, ({ name, vram_total: vramTotal }) => ({ name, vramTotal }))
    })
  )
  const boot = Effect.flatMap(comfy("GetFeatures"), ({ server_boot_id: bootId }) =>
    Predicate.isString(bootId) ? found({ bootId }) : Effect.void
  )
  yield* Effect.all([Effect.ignore(stats), Effect.ignore(boot)], { concurrency: 2, discard: true })
})

const idAt = Effect.fnUntraced(function* (startedAt: DateTime.Utc) {
  const random = yield* secureRandom
  const digits = Hex.encode(yield* random.randomBytes(3))
  const [day, time = ""] = String.split(DateTime.formatIso(startedAt), "T")
  return RunRecord.RunId.make(`${String.replace(day, /\D/g, "")}-${String.replace(time, /\D/g, "")}-${digits}`)
})

/**
 * A new id for a record, as `record` makes one for a run that is given none:
 * the time now and random digits. Records are listed by the time in their ids,
 * so make it right before the run it is for.
 *
 * @since 0.0.8
 * @category recording
 */
export const newId: Effect.Effect<RunRecord.RunId> = Effect.flatMap(DateTime.now, (now) => idAt(now))

const secondMs = 1_000

const notWritten = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.catchCause(effect, (cause) => Effect.logDebug("A run record was not written", cause))

// Writes the record until the run has ended. Each write is done before the
// next begins, so an older one never replaces a newer one.
const keepWriting = Effect.fnUntraced(function* (
  options: Options,
  startedAt: DateTime.Utc,
  { now, state }: Pick<Recording, "now" | "state">
) {
  const records = yield* RunRecords
  const id = options.id ?? (yield* idAt(startedAt))
  const { id: key, mark } = yield* records.marker
  const { backend, source, url } = options
  const address = url === undefined ? undefined : Hiding.address(url)
  const shownSource =
    source === undefined ? undefined : { kind: source.kind, name: yield* Hiding.sourceName(mark, source) }
  // Hidden once, since a workflow is far larger than the rest of its record.
  const workflows = yield* Ref.make<Pick<RunRecord.RunRecord, "workflow"> & { readonly of?: ApiWorkflow | undefined }>(
    {}
  )
  const workflowOf = Effect.fnUntraced(function* (of: ApiWorkflow) {
    const hidden = yield* Ref.get(workflows)
    if (hidden.of === of) {
      return hidden.workflow
    }
    const workflow = yield* Hiding.workflow(mark, of)
    yield* Ref.set(workflows, { of, workflow })
    return workflow
  })
  const write = Effect.fnUntraced(
    function* ({ following, server }: State) {
      const { workflow } = following
      yield* records.save({
        version: 1,
        id,
        startedAt,
        writtenAt: yield* DateTime.now,
        key,
        source: shownSource,
        server: { url: address, backend, ...server },
        workflow: workflow === undefined ? undefined : yield* workflowOf(workflow),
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

  // An id made here is new, but one it was given may be another record's.
  if (options.id !== undefined && !(yield* records.claim(id))) {
    yield* Effect.logWarning(`A run is not recorded: another record has its id, ${id}`)
    return
  }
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
  const state = yield* Ref.make<State>({ following: Following.start(options.workflow), server: {}, isLast: false })
  const now = yield* Queue.sliding<void>(1)
  // Detached, since the last write comes after the stream has ended.
  const writer = yield* Effect.forkDetach(keepWriting(options, startedAt, { now, state }))
  const { comfy } = options
  const server = yield* Effect.forkDetach(
    comfy === undefined
      ? Effect.void
      : describeServer(comfy, (found) =>
          Ref.update(state, (before) => ({ ...before, server: { ...before.server, ...found } }))
        )
  )
  const recording: Recording = {
    at: Effect.map(Clock.monotonicTimeNanos, (at) => globalThis.Number(at - started) / 1_000_000),
    state,
    now,
    writer,
    server
  }
  return recording
})

const update = (
  { at, state }: Recording,
  change: (before: Following.Following, at: number) => Following.Following
): Effect.Effect<void> =>
  Effect.flatMap(at, (ms) => Ref.update(state, (before) => ({ ...before, following: change(before.following, ms) })))

const writeSoon = ({ now }: Recording) => Queue.offer(now, undefined)

const observe = Effect.fnUntraced(function* (recording: Recording, event: RunEvent) {
  yield* update(recording, (before, at) => Following.observe(before, event, at))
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
  yield* settled(recording.server, 250)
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
