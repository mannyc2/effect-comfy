/** What a pool notes of a prompt that it did not send, from what a ComfyUI answers about it. */
import { assert, layer } from "@effect/vitest"
import { Array, DateTime, Effect, Option, Stream } from "effect"
import { TestClock } from "effect/testing"
import { ComfySchema } from "../../src/index.ts"
import { PoolRouting, type PoolSchema, PromptDirectory } from "../../src/pool/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import { gpu0, gpu1, openPool, Platform, queueOf } from "../pools.ts"
import { workflow } from "../runs.ts"

const promptId = ComfySchema.PromptId.make("6a1f0f5e-8c4e-4d0a-9d3c-0e7a5b1c2d3e")
const nextId = ComfySchema.PromptId.make("6a1f0f5e-8c4e-4d0a-9d3c-0e7a5b1c2d3f")

const openNoting = Effect.gen(function* () {
  const directory = yield* PromptDirectory.memory()
  const opened = yield* openPool([{}, {}], { promptDirectory: Effect.succeed(directory) })
  const ownerOf = (id: ComfySchema.PromptId) =>
    Effect.map(directory.get(id), (owner) => Option.getOrUndefined(owner)?.backendId)
  return {
    ...opened,
    /** The backend the prompt is noted to be on, and those its picture is. */
    noted: Effect.all({ prompt: ownerOf(promptId), picture: directory.locateArtifact(FakeComfy.outputImage) }),
    /** When it was noted where the prompt is. */
    notedAt: Effect.map(directory.get(promptId), (owner) =>
      Option.map(owner, ({ recordedAt }) => DateTime.toEpochMillis(recordedAt))
    ),
    ownerOf
  }
})

type Noting = Effect.Success<typeof openNoting>

const itself = (picture: ReadonlyArray<PoolSchema.BackendId>) => ({ prompt: gpu1, picture })

layer(Platform)("A pool", (test) => {
  test.effect.each<
    readonly [read: string, call: (opened: Noting) => Effect.Effect<unknown, { readonly name: string }>, tells: string]
  >([
    ["GetHistory of all", ({ pool }) => pool("GetHistory", {}), "both"],
    ["GetHistory of the prompt", ({ pool }) => pool("GetHistory", { promptId }), "both"],
    ["GetHistory of one backend", ({ pool }) => PoolRouting.withBackend(pool("GetHistory", {}), gpu1), "both"],
    ["GetJob", ({ pool }) => pool("GetJob", { promptId }), "both"],
    ["GetJob of one backend", ({ pool }) => PoolRouting.withBackend(pool("GetJob", { promptId }), gpu1), "both"],
    ["ListJobs", ({ pool }) => pool("ListJobs", {}), "prompt"],
    ["ListJobs of one backend", ({ pool }) => PoolRouting.withBackend(pool("ListJobs", {}), gpu1), "prompt"],
    ["WatchPrompt", ({ pool }) => Stream.runDrain(pool("WatchPrompt", { promptId })), "both"],
    [
      "WatchPrompt of one backend",
      ({ pool }) => Stream.runDrain(PoolRouting.withBackend(pool("WatchPrompt", { promptId }), gpu1)),
      "both"
    ],
    ["GetClusterHistory", ({ control }) => control("GetClusterHistory", {}), "both"],
    ["GetClusterHistory of one backend", ({ control }) => control("GetClusterHistory", { backendId: gpu1 }), "both"],
    ["LocatePrompt", ({ control }) => control("LocatePrompt", { promptId }), "both"]
  ])("notes from %s where a finished prompt is, and its picture", ([, call, tells]) =>
    Effect.gen(function* () {
      const opened = yield* openNoting
      yield* opened.on(gpu1, ({ Run }) => Stream.runDrain(Run({ workflow: workflow("KSampler"), promptId })))
      assert.deepStrictEqual(yield* opened.noted, { prompt: undefined, picture: [] })
      yield* call(opened)
      assert.deepStrictEqual(yield* opened.noted, itself(tells === "both" ? [gpu1] : []))
    })
  )

  test.effect.each<
    readonly [read: string, call: (opened: Noting) => Effect.Effect<unknown, { readonly name: string }>]
  >([
    ["GetQueue", ({ pool }) => pool("GetQueue")],
    ["GetQueue of one backend", ({ pool }) => PoolRouting.withBackend(pool("GetQueue"), gpu1)],
    ["GetClusterQueue", ({ control }) => control("GetClusterQueue")],
    ["a check of the backend", ({ backends }) => backends.probe(gpu1)]
  ])("notes from %s where the prompts are that run and wait, and how many", ([, call]) =>
    Effect.gen(function* () {
      const opened = yield* openNoting
      yield* opened.on(gpu1, ({ QueuePrompt }) =>
        Effect.andThen(
          QueuePrompt({ workflow: workflow("Busy"), promptId }),
          QueuePrompt({ workflow: workflow("KSampler"), promptId: nextId })
        )
      )
      yield* call(opened)
      assert.deepStrictEqual(yield* Effect.forEach([promptId, nextId], (id) => opened.ownerOf(id)), [gpu1, gpu1])
      const snapshots = yield* opened.backends.snapshots
      assert.deepStrictEqual(
        Array.map(snapshots, (snapshot) => queueOf(snapshot)),
        [0, 2]
      )
    })
  )

  // A directory may write each note to a disk.
  test.effect("notes a prompt that stays in a queue every five minutes, not on each check", () =>
    Effect.gen(function* () {
      const { backends, notedAt, on } = yield* openNoting
      yield* on(gpu1, ({ QueuePrompt }) => QueuePrompt({ workflow: workflow("Busy"), promptId }))
      const times = yield* Effect.forEach(["0 minutes", "4 minutes", "1 minute"] as const, (wait) =>
        TestClock.adjust(wait).pipe(Effect.andThen(backends.probe(gpu1)), Effect.andThen(notedAt))
      )
      assert.deepStrictEqual(times, [Option.some(0), Option.some(0), Option.some(300_000)])
    })
  )

  test.effect("notes where a picture is as soon as it is made, before the run ends", () =>
    Effect.gen(function* () {
      const { noted, pool } = yield* openNoting
      // Its second picture is never done.
      const two = {
        ...workflow("KSampler"),
        "10": { class_type: "Busy", inputs: {} },
        "11": { class_type: "SaveImage", inputs: { images: ["10", 0] } }
      }
      yield* pool("Run", { workflow: two, promptId }).pipe(
        PoolRouting.withBackend(gpu1),
        Stream.takeUntil((event) => ComfySchema.RunEvent.guards.Executed(event)),
        Stream.runDrain
      )
      assert.deepStrictEqual(yield* noted, itself([gpu1]))
    })
  )

  test.effect("keeps to the first backend of a prompt that is sent to another on purpose", () =>
    Effect.gen(function* () {
      const { noted, pool } = yield* openNoting
      const run = pool("Run", { workflow: workflow("KSampler"), promptId })
      yield* Stream.runDrain(PoolRouting.withBackend(run, gpu1))
      yield* Stream.runDrain(PoolRouting.withBackend(run, gpu0))
      assert.deepStrictEqual(yield* noted, itself([gpu0, gpu1]))
    })
  )
})
