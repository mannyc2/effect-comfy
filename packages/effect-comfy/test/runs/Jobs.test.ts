/** Prompts after the fact: ComfyUI's list of jobs, one job in full, and the history. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Stream } from "effect"
import { ComfyClient, ComfyError, type ComfyRpcs, ComfySchema } from "../../src/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import { Env, workflow } from "../runs.ts"

type Name = "succeeded" | "failed" | "waiting"

// A prompt that succeeded, then one that failed, then one that still waits.
const threeJobs = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const [succeeded, failed, waiting] = yield* Effect.all([
    ComfySchema.randomPromptId,
    ComfySchema.randomPromptId,
    ComfySchema.randomPromptId
  ])
  yield* Stream.runDrain(
    comfy("Run", {
      workflow: workflow("KSampler"),
      promptId: succeeded,
      extraData: { extra_pnginfo: { workflow: { id: "editor-1" } } }
    })
  )
  yield* Effect.flip(Stream.runDrain(comfy("Run", { workflow: workflow("Fails"), promptId: failed })))
  yield* comfy("QueuePrompt", { workflow: workflow("Waits"), promptId: waiting })
  return { comfy, ids: { succeeded, failed, waiting } }
})

layer(Env, { buildPerTest: true })("ListJobs", (it) => {
  it.effect.each<
    readonly [
      asked: string,
      options: Parameters<typeof ComfyRpcs.ListJobs.payloadSchema.make>[0],
      jobs: ReadonlyArray<Name>,
      pagination: ComfySchema.JobsPagination
    ]
  >([
    ["every job, newest first", {}, ["waiting", "failed", "succeeded"], { offset: 0, total: 3, hasMore: false }],
    [
      "those with one of some statuses",
      { status: ["failed", "cancelled"] },
      ["failed"],
      { offset: 0, total: 1, hasMore: false }
    ],
    ["those of a workflow", { workflowId: "editor-1" }, ["succeeded"], { offset: 0, total: 1, hasMore: false }],
    [
      "the oldest first",
      { sortBy: "created_at", sortOrder: "asc" },
      ["succeeded", "failed", "waiting"],
      { offset: 0, total: 3, hasMore: false }
    ],
    ["a first page", { limit: 2 }, ["waiting", "failed"], { offset: 0, limit: 2, total: 3, hasMore: true }],
    ["the page after", { offset: 2, limit: 2 }, ["succeeded"], { offset: 2, limit: 2, total: 3, hasMore: false }]
  ])("gives %s", ([, options, jobs, pagination]) =>
    Effect.gen(function* () {
      const { comfy, ids } = yield* threeJobs
      const page = yield* comfy("ListJobs", options)
      assert.deepStrictEqual(
        Array.map(page.jobs, (job) => job.id),
        Array.map(jobs, (name) => ids[name])
      )
      assert.deepStrictEqual(page.pagination, pagination)
    })
  )

  it.effect("tells how each job stands, what it made, and why it failed", () =>
    Effect.gen(function* () {
      const { comfy } = yield* threeJobs
      const { jobs } = yield* comfy("ListJobs", {})
      assert.deepStrictEqual(
        Array.map(jobs, (job) => ({
          status: job.status,
          workflowId: job.workflowId,
          outputs: [job.outputsCount, job.previewableOutputsCount],
          preview: job.previewOutput,
          error: job.executionError?.classType
        })),
        [
          { status: "pending", workflowId: undefined, outputs: [0, 0], preview: undefined, error: undefined },
          { status: "failed", workflowId: undefined, outputs: [0, 0], preview: undefined, error: "KSampler" },
          {
            status: "completed",
            workflowId: "editor-1",
            outputs: [1, 1],
            preview: { ...FakeComfy.outputImage, nodeId: "9", mediaType: "images" },
            error: undefined
          }
        ]
      )
    })
  )
})

layer(Env, { buildPerTest: true })("One prompt", (it) => {
  it.effect("is given in full by GetJob, as far as it has come", () =>
    Effect.gen(function* () {
      const { comfy, ids } = yield* threeJobs
      const succeeded = yield* comfy("GetJob", { promptId: ids.succeeded })
      assert.strictEqual(succeeded.status, "completed")
      assert.deepStrictEqual(ComfySchema.imagesOf(succeeded.outputs ?? {}), [FakeComfy.outputImage])
      assert.deepStrictEqual(succeeded.workflow?.["prompt"], workflow("KSampler"))
      assert.strictEqual(succeeded.executionStatus?.["status_str"], "success")
      const failed = yield* comfy("GetJob", { promptId: ids.failed })
      assert.deepStrictEqual([failed.status, failed.executionError?.message], ["failed", "CUDA out of memory"])
      const waiting = yield* comfy("GetJob", { promptId: ids.waiting })
      assert.deepStrictEqual([waiting.status, waiting.outputs], ["pending", undefined])
    })
  )

  it.effect("is not found by GetJob when ComfyUI does not have it", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const promptId = yield* ComfySchema.randomPromptId
      assert.deepStrictEqual(
        yield* Effect.flip(comfy("GetJob", { promptId })),
        new ComfyError.PromptNotFound({ promptId })
      )
    })
  )

  it.effect("leaves the history when it is deleted, and deleting it again succeeds", () =>
    Effect.gen(function* () {
      const { comfy, ids } = yield* threeJobs
      yield* comfy("DeleteHistory", { promptIds: [ids.failed] })
      yield* comfy("DeleteHistory", { promptIds: [ids.failed] })
      assert.deepStrictEqual(
        Array.map(yield* comfy("GetHistory", {}), ({ promptId }) => promptId),
        [ids.succeeded]
      )
      assert.deepStrictEqual(yield* comfy("GetHistory", { promptId: ids.failed }), [])
    })
  )
})
