import { assert, describe, it } from "@effect/vitest"
import { Array } from "effect"
import { ComfySchema } from "../../src/index.ts"
import { orderJobs } from "../../src/pool/internal/dispatchMerge.ts"

const idOf = (n: number) => ComfySchema.PromptId.make(`00000000-0000-4000-8000-00000000000${n}`)

const job = (
  n: number,
  times: { readonly created?: number; readonly started?: number; readonly ended?: number }
): ComfySchema.JobEntry => ({
  id: idOf(n),
  status: "completed",
  ...(times.created === undefined ? {} : { createTime: times.created }),
  ...(times.started === undefined ? {} : { executionStartTime: times.started }),
  ...(times.ended === undefined ? {} : { executionEndTime: times.ended })
})

// Ran 40 ms; ran 10 ms; never started, so 0; ran 95 ms, with no creation
// time, so created at 0; created with job 2 and ran as long, so the id decides.
const jobs = [
  job(1, { created: 1, started: 10, ended: 50 }),
  job(2, { created: 2, started: 10, ended: 20 }),
  job(3, { created: 3 }),
  job(4, { started: 5, ended: 100 }),
  job(5, { created: 2, started: 30, ended: 40 })
]

const sorted = (sortBy?: ComfySchema.JobSortBy, sortOrder?: ComfySchema.SortOrder) =>
  Array.map(Array.sort(jobs, orderJobs(sortBy, sortOrder)), (entry) => entry.id)

const ids = (...numbers: ReadonlyArray<number>) => Array.map(numbers, (n) => idOf(n))

describe("orderJobs", () => {
  it("sorts as ComfyUI's /api/jobs does, newest first by default, the id breaking ties", () => {
    assert.deepStrictEqual(sorted(), ids(3, 5, 2, 1, 4))
    assert.deepStrictEqual(sorted("created_at", "desc"), ids(3, 5, 2, 1, 4))
    assert.deepStrictEqual(sorted(undefined, "asc"), ids(4, 1, 2, 5, 3))
  })

  it("sorts by how long a job ran, 0 for one that did not both start and end", () => {
    assert.deepStrictEqual(sorted("execution_duration"), ids(4, 1, 5, 2, 3))
    assert.deepStrictEqual(sorted("execution_duration", "asc"), ids(3, 2, 5, 1, 4))
  })
})
