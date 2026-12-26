/** ComfyUI's list of jobs, which reads the queue and the history (`comfy_execution/jobs.py`). */
import { Array, Effect, Layer, Option, Order, Predicate, Record, Result, Schema, String, SubscriptionRef } from "effect"
import { HttpRouter } from "effect/http"
import * as ComfySchema from "../../ComfySchema.ts"
import * as Jobs from "./jobs.ts"
import * as Python from "./python.ts"
import { json, queryParam } from "./answers.ts"
import { decodeObject } from "./nodes.ts"
import { FakeState, type HistoryRecord, type Job } from "./state.ts"

const ExtraPngInfo = Schema.Struct({
  extra_pnginfo: Schema.Struct({ workflow: Schema.Struct({ id: Schema.optional(Schema.Unknown) }) })
})

const decodeExtraPngInfo = Schema.decodeUnknownOption(ExtraPngInfo)

// `jobs.py`'s `_extract_job_metadata`: the editor workflow's id, if any.
const jobWorkflowId = (job: Job): unknown =>
  Option.getOrUndefined(
    Option.flatMapNullishOr(decodeExtraPngInfo(job.extraData), (extra) => extra.extra_pnginfo.workflow.id)
  )

// `prune_dict`: ComfyUI leaves out every key whose value is `None`.
const pruned = (job: Readonly<Record<string, unknown>>) =>
  Record.filter(job, (value) => value !== undefined && value !== null)

// `normalize_queue_item`: a queued or running prompt.
const queuedJob = (job: Job, status: "pending" | "in_progress") =>
  pruned({
    id: job.promptId,
    status,
    priority: job.number,
    create_time: job.createTime,
    outputs_count: 0,
    previewable_outputs_count: 0,
    workflow_id: jobWorkflowId(job)
  })

// The data of the first history message of one of `types`, which the
// history keeps as `[type, data]`.
const messageData = (record: HistoryRecord, types: ReadonlyArray<string>) =>
  Array.findFirst(record.status.messages, ([type, data]) =>
    Array.contains(types, type) ? decodeObject(data) : Option.none()
  )

const timestampOf = (data: Option.Option<Readonly<Record<string, unknown>>>) =>
  Option.getOrUndefined(Option.flatMap(data, (fields) => Record.get(fields, "timestamp")))

// `normalize_history_item`: a prompt in the history. An error that came with
// an interrupt is a cancel.
const historyJob = (record: HistoryRecord) => {
  const ended = messageData(record, ["execution_success", "execution_error", "execution_interrupted"])
  const error = messageData(record, ["execution_error"])
  const interrupted = Option.isSome(messageData(record, ["execution_interrupted"]))
  const status = record.status.status_str === "error" ? (interrupted ? "cancelled" : "failed") : "completed"
  const summary = Jobs.outputsSummary(record.outputs)
  return pruned({
    id: record.job.promptId,
    status,
    priority: record.job.number,
    create_time: record.job.createTime,
    execution_start_time: timestampOf(messageData(record, ["execution_start"])),
    execution_end_time: timestampOf(ended),
    execution_error: Option.getOrUndefined(error),
    outputs_count: summary.count,
    previewable_outputs_count: summary.previewable,
    preview_output: summary.preview,
    workflow_id: jobWorkflowId(record.job)
  })
}

// `get_job` for a prompt in the history: its outputs (3D files named by a
// string made files, `None` items dropped), status, meta and what was queued.
const historyJobDetail = (record: HistoryRecord) => ({
  ...historyJob(record),
  outputs: Record.map(record.outputs, (nodeOutputs) =>
    Option.match(decodeObject(nodeOutputs), {
      onNone: () => nodeOutputs,
      onSome: (lists) =>
        Record.map(lists, (items, mediaType) =>
          mediaType === "animated" || !Array.isArray(items)
            ? items
            : Array.filterMap(items, (item) =>
                item === null || item === undefined
                  ? Result.failVoid
                  : Result.succeed(
                      Option.getOrElse(Predicate.isString(item) ? Jobs.outputItem(item) : Option.none(), () => item)
                    )
              )
        )
    })
  ),
  execution_status: record.status,
  execution_meta: record.meta,
  workflow: { prompt: record.job.prompt, extra_data: record.job.extraData }
})

// `apply_sorting`: Python's stable sort, by creation time or by how long a
// job ran (0 unless it has both times).
const jobSortKey = (sortBy: string, job: Readonly<Record<string, unknown>>): number => {
  const number = (key: string) =>
    Option.getOrElse(
      Option.filter(Record.get(job, key), (value) => Predicate.isNumber(value)),
      () => 0
    )
  if (sortBy !== "execution_duration") {
    return number("create_time")
  }
  const start = number("execution_start_time")
  const end = number("execution_end_time")
  return start !== 0 && end !== 0 ? end - start : 0
}

/** Every prompt as a job. */
export const JobRoutes = Layer.mergeAll(
  HttpRouter.add(
    "GET",
    "/api/jobs",
    Effect.gen(function* () {
      const state = yield* FakeState
      const statusParam = yield* queryParam("status")
      const sortBy = String.toLowerCase(Option.getOrElse(yield* queryParam("sort_by"), () => "created_at"))
      const sortOrder = String.toLowerCase(Option.getOrElse(yield* queryParam("sort_order"), () => "desc"))
      const statuses = Option.map(
        Option.filter(statusParam, (raw) => raw !== ""),
        (raw) =>
          Array.filterMap(String.split(raw, ","), (part) => {
            const status = String.toLowerCase(String.trim(part))
            return status === "" ? Result.failVoid : Result.succeed(status)
          })
      )
      // As ComfyUI checks them, in this order, each with its own message.
      const invalid = Array.filter(
        Option.getOrElse(statuses, () => []),
        (status) => !Schema.is(ComfySchema.JobStatus)(status)
      )
      if (Array.isReadonlyArrayNonEmpty(invalid)) {
        return json(
          {
            error: `Invalid status value(s): ${Array.join(invalid, ", ")}. Valid values: ${Array.join(ComfySchema.JobStatus.literals, ", ")}`
          },
          400
        )
      }
      if (sortBy !== "created_at" && sortBy !== "execution_duration") {
        return json({ error: "sort_by must be 'created_at' or 'execution_duration'" }, 400)
      }
      if (sortOrder !== "asc" && sortOrder !== "desc") {
        return json({ error: "sort_order must be 'asc' or 'desc'" }, 400)
      }
      const limitParam = yield* queryParam("limit")
      const limit = Option.map(limitParam, (text) => Python.int(text))
      if (Option.isSome(limit) && Option.isNone(limit.value)) {
        return json({ error: "limit must be an integer" }, 400)
      }
      const pageSize = Option.flatten(limit)
      if (Option.exists(pageSize, (size) => size <= 0)) {
        return json({ error: "limit must be a positive integer" }, 400)
      }
      const offsetParam = yield* queryParam("offset")
      const offsetValue = Option.map(offsetParam, (text) => Python.int(text))
      if (Option.isSome(offsetValue) && Option.isNone(offsetValue.value)) {
        return json({ error: "offset must be an integer" }, 400)
      }
      // A negative offset counts as none.
      const offset = Math.max(
        0,
        Option.getOrElse(Option.flatten(offsetValue), () => 0)
      )
      const workflowId = Option.filter(yield* queryParam("workflow_id"), (id) => id !== "")

      const { history, pending, running } = yield* SubscriptionRef.get(state.prompts)
      const wanted = (status: string) =>
        Option.match(statuses, { onNone: () => true, onSome: (all) => Array.contains(all, status) })
      const all = [
        ...(wanted("in_progress") ? Array.map(running, (job) => queuedJob(job, "in_progress")) : []),
        ...(wanted("pending") ? Array.map(pending.items, (job) => queuedJob(job, "pending")) : []),
        ...Array.filter(
          Array.map(history, ([, record]) => historyJob(record)),
          (job) => Option.exists(Record.get(job, "status"), (status) => Predicate.isString(status) && wanted(status))
        )
      ]
      const matching = Option.match(workflowId, {
        onNone: () => all,
        onSome: (id) =>
          Array.filter(all, (job) => Option.exists(Record.get(job, "workflow_id"), (value) => value === id))
      })
      const ascending = Order.mapInput(Order.Number, (job: Readonly<Record<string, unknown>>) =>
        jobSortKey(sortBy, job)
      )
      const sorted = Array.sort(matching, sortOrder === "desc" ? Order.flip(ascending) : ascending)
      const total = sorted.length
      const rest = Array.drop(sorted, offset)
      const jobs = Option.match(pageSize, { onNone: () => rest, onSome: (size) => Array.take(rest, size) })
      return json({
        jobs,
        pagination: { offset, limit: Option.getOrNull(pageSize), total, has_more: offset + jobs.length < total }
      })
    })
  ),
  HttpRouter.add(
    "GET",
    "/api/jobs/:jobId",
    Effect.gen(function* () {
      const state = yield* FakeState
      const { jobId = "" } = yield* HttpRouter.params
      const { history, pending, running } = yield* SubscriptionRef.get(state.prompts)
      const found = Option.firstSomeOf([
        Option.map(
          Array.findFirst(history, ([id]) => id === jobId),
          ([, record]) => historyJobDetail(record)
        ),
        Option.map(
          Array.findFirst(running, (job) => job.promptId === jobId),
          (job) => queuedJob(job, "in_progress")
        ),
        Option.map(
          Array.findFirst(pending.items, (job) => job.promptId === jobId),
          (job) => queuedJob(job, "pending")
        )
      ])
      return Option.match(found, {
        onNone: () => json({ error: "Job not found" }, 404),
        onSome: (job) => json(job)
      })
    })
  )
)
