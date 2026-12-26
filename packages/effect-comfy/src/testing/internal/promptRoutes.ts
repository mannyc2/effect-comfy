/** ComfyUI's queue and its history: what queues, stops and forgets a prompt. */
import { Array, Effect, Layer, Option, Predicate, Record, Ref, Schema, SubscriptionRef } from "effect"
import { HttpRouter, HttpServerRequest } from "effect/http"
import * as ComfySchema from "../../ComfySchema.ts"
import * as Wire from "../../internal/wire.ts"
import * as Python from "./python.ts"
import { replaceNodes } from "../../internal/replaceNodes.ts"
import { decodeJson, empty, json, queryParam, serverError } from "./answers.ts"
import { checkFiles, existsAnnotated, isUnlisted } from "./fileCheck.ts"
import { nodeReplacements } from "./fixtures.ts"
import { statusFrame } from "./frames.ts"
import { gotPrompt, writeLog } from "./log.ts"
import { nodeClasses } from "./nodeClasses.ts"
import { definitionGivesImage } from "./imageOutputs.ts"
import { classTypeOf, decodeObject, workflowOf } from "./nodes.ts"
import { Outcome } from "./outcome.ts"
import { PromptBody, decodeWorkflow, isJobId, promptExtraData, refused, workflowMetadata } from "./promptBody.ts"
import { recordPost } from "./recordPost.ts"
import { picks } from "./scenarios.ts"
import { sendTo } from "./sockets.ts"
import { FakeState, type History, type HistoryRecord, type Job, queueItem, remainingIn } from "./state.ts"

// A `POST /queue` or `POST /history` body: ids to delete, or everything.
const Deletion = Schema.Struct({
  delete: Schema.optional(Schema.Array(Schema.String)),
  clear: Schema.optional(Schema.Boolean)
})

// A `POST /free` body.
const Freeing = Schema.Struct({ free_memory: Schema.optional(Schema.Boolean) })

// Prompt ids are UUIDs, never integer-like, so an object keeps their order.
const toLegacyHistory = (record: HistoryRecord) => ({
  prompt: queueItem(record.job),
  outputs: record.outputs,
  status: record.status,
  meta: record.meta
})

const historyJson = (entries: History) =>
  json(Record.fromEntries(Array.map(entries, ([id, record]) => [id, toLegacyHistory(record)] as const)))

// A query parameter ComfyUI reads with `int()`: none when it is absent, and a
// failure for text `int()` raises on.
const intParam = (name: string) =>
  Effect.flatMap(queryParam(name), (value) =>
    Option.match(value, {
      onNone: () => Effect.succeedNone,
      onSome: (text) => Effect.asSome(Effect.fromOption(Python.int(text)))
    })
  )

// The entries `get_history` gives: from `offset`, or, when that is negative
// (-1 when absent), the newest `max_items`; then no more than `max_items`,
// but one at least, since it counts only after adding an entry.
const historyPage = (history: History, maxItems: Option.Option<number>, offset: Option.Option<number>): History => {
  const from = Option.getOrElse(offset, () => -1)
  const start = from < 0 && Option.isSome(maxItems) ? history.length - maxItems.value : from
  const rest = Array.drop(history, start)
  return Option.match(maxItems, { onNone: () => rest, onSome: (max) => Array.take(rest, Math.max(max, 1)) })
}

/** The queue, and the history of what it ran. */
export const PromptRoutes = Layer.mergeAll(
  HttpRouter.add(
    "GET",
    "/prompt",
    Effect.gen(function* () {
      const state = yield* FakeState
      return json({ exec_info: { queue_remaining: remainingIn(yield* SubscriptionRef.get(state.prompts)) } })
    })
  ),
  HttpRouter.add(
    "POST",
    "/prompt",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const state = yield* FakeState
      // ComfyUI logs the request before it reads the body.
      yield* writeLog(state, gotPrompt)
      const text = yield* Effect.orDie(request.text)
      const posted = yield* Effect.orDie(decodeJson(text))
      const body = yield* Effect.orDie(Schema.decodeUnknownEffect(PromptBody)(posted))
      yield* Ref.update(state.posts, (all) => [...all, { path: "/prompt", body: posted }])
      // ComfyUI numbers a body before it checks the rest: by the `number` it
      // sends, which must be one to `float()`, or else by its count, which
      // only then moves on, so a body it refuses uses up a number too.
      const number =
        body.number === undefined
          ? Option.some(
              yield* Effect.map(
                Ref.getAndUpdate(state.counter, (n) => n + 1),
                (count) => (Python.truthy(body.front) ? 0 - count : count)
              )
            )
          : Python.float(body.number)
      if (Option.isNone(number)) {
        return serverError
      }
      if (body.prompt === undefined) {
        return refused("no_prompt", "No prompt provided", "No prompt provided")
      }
      // A missing or null id is ComfyUI's to make.
      if (Predicate.isNotNullish(body.prompt_id) && !isJobId(body.prompt_id)) {
        return refused(
          "invalid_prompt_id",
          "prompt_id must be a valid UUID",
          "prompt_id must be a UUID string in canonical lowercase hyphenated form; omit it to let the server generate one"
        )
      }
      // ComfyUI makes an id for a prompt whose body names none before it
      // validates the prompt, which is when the fake asks `onPrompt`.
      const promptId = isJobId(body.prompt_id) ? body.prompt_id : ComfySchema.PromptId.make(yield* Python.uuid4)
      const createdSeq = yield* Ref.get(state.counter)
      const createTime = 1_700_000_000_000 + createdSeq * 1000
      const extraData = promptExtraData(
        body,
        Option.filter(Option.fromNullishOr(request.headers["comfy-usage-source"]), (source) => source !== ""),
        createTime
      )
      const sent = decodeWorkflow(body.prompt)
      const classes = yield* nodeClasses
      // ComfyUI replaces the classes it renamed before it checks the prompt.
      const workflow = Option.map(sent, (each) =>
        replaceNodes(each, Wire.toNodeReplacements(state.options.nodeReplacements ?? nodeReplacements), (classType) =>
          Record.has(classes, classType)
        )
      )
      const stored = yield* Ref.get(state.images)
      const isThere = (file: string) =>
        existsAnnotated(stored, file) || (state.options.trustsUnlisted === true && isUnlisted(file))
      const files = Option.map(workflow, (each) =>
        checkFiles(classes, (file) => isThere(file), each, body.partial_execution_targets)
      )
      const outcome = yield* Option.match(
        Option.all([workflow, files, Option.fromUndefinedOr(state.options.onPrompt)]),
        {
          onNone: () => Effect.succeed(Outcome.cases.Default.make({})),
          onSome: ([submitted, { failed }, onPrompt]) =>
            onPrompt({
              promptId,
              workflow: submitted,
              clientId: body.client_id,
              extraData,
              outputs: body.partial_execution_targets,
              missingFiles: failed
            })
        }
      )
      if (Outcome.guards.Reject(outcome)) {
        return json(
          {
            error: {
              type: outcome.errorType,
              message: outcome.message,
              details: outcome.details ?? "",
              extra_info: outcome.extraInfo ?? {}
            },
            node_errors: outcome.nodeErrors ?? {}
          },
          400
        )
      }
      const played = Outcome.guards.Default(outcome) ? Option.none() : Option.some(outcome)
      if (Option.isNone(played) && picks(body.prompt, "BadNode")) {
        return json(
          {
            error: {
              type: "prompt_outputs_failed_validation",
              message: "Prompt outputs failed validation",
              details: "",
              extra_info: {}
            },
            node_errors: {
              "9": {
                errors: [{ type: "required_input_missing", message: "Required input is missing", details: "images" }],
                dependent_outputs: ["9"],
                class_type: "BadNode"
              }
            }
          },
          400
        )
      }
      if (Option.isSome(files) && files.value.refused) {
        return json(
          {
            error: {
              type: "prompt_outputs_failed_validation",
              message: "Prompt outputs failed validation",
              details: files.value.details,
              extra_info: {}
            },
            node_errors: files.value.nodeErrors
          },
          400
        )
      }
      const prompt = Option.getOrElse(workflow, () => body.prompt)
      const outputsToExecute = Option.match(files, { onNone: () => [], onSome: (each) => each.good })
      const job: Job = {
        number: number.value,
        promptId,
        clientId: body.client_id,
        prompt,
        played,
        workflow: Option.getOrElse(workflowMetadata(body), () => ({})),
        extraData,
        outputsToExecute,
        imageOutputs: Array.filter(outputsToExecute, (node) => {
          const classType = classTypeOf(workflowOf(prompt), node)
          return Option.exists(Record.get(classes, classType), (each) => definitionGivesImage(classType, each))
        }),
        failedOutputs: Option.match(files, { onNone: () => [], onSome: (each) => each.failed }),
        createTime
      }
      if (Option.isSome(sent)) {
        yield* Ref.update(state.queued, (all) => [...all, sent.value])
      }
      const remaining = remainingIn(
        yield* SubscriptionRef.updateAndGet(state.prompts, (prompts) => ({
          ...prompts,
          pending: Python.push(prompts.pending, job)
        }))
      )
      yield* sendTo(state, undefined, statusFrame(remaining))
      // A prompt some of whose outputs failed is queued with the report on them.
      return json({
        prompt_id: job.promptId,
        number: job.number,
        node_errors: Option.match(files, { onNone: () => ({}), onSome: (each) => each.nodeErrors })
      })
    })
  ),
  HttpRouter.add(
    "GET",
    "/queue",
    Effect.gen(function* () {
      const state = yield* FakeState
      const { pending, running } = yield* SubscriptionRef.get(state.prompts)
      return json({
        queue_running: Array.map(running, (prompt) => queueItem(prompt)),
        // ComfyUI sends its heap's list, which is not the order prompts run in.
        queue_pending: Array.map(pending.items, (prompt) => queueItem(prompt))
      })
    })
  ),
  HttpRouter.add(
    "POST",
    "/queue",
    Effect.gen(function* () {
      const state = yield* FakeState
      const body = yield* recordPost("/queue", Deletion)
      // As ComfyUI does: it clears the queue, then deletes one pending prompt
      // with each id, the first in the heap's list (`delete_queue_item`).
      // Running prompts stay, and unknown ids are skipped.
      const remaining = remainingIn(
        yield* SubscriptionRef.updateAndGet(state.prompts, (prompts) => ({
          ...prompts,
          pending: Array.reduce(
            body.delete ?? [],
            body.clear === true ? { ...prompts.pending, items: [] } : prompts.pending,
            (heap, promptId) => Python.removeFirst(heap, (job) => job.promptId === promptId)
          )
        }))
      )
      yield* sendTo(state, undefined, statusFrame(remaining))
      return empty()
    })
  ),
  HttpRouter.add(
    "POST",
    "/interrupt",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const state = yield* FakeState
      const posted = yield* Effect.option(decodeJson(yield* Effect.orDie(request.text)))
      if (Option.isSome(posted)) {
        yield* Ref.update(state.posts, (all) => [...all, { path: "/interrupt", body: posted.value }])
      }
      // ComfyUI reads a body that is not JSON as `{}`, and fails on JSON that
      // is not an object, which has no `get`.
      const body = Option.match(posted, {
        onNone: () => Option.some(Record.empty<string, unknown>()),
        onSome: (value) => decodeObject(value)
      })
      if (Option.isNone(body)) {
        return serverError
      }
      // A `prompt_id` Python takes as true interrupts only that prompt, and
      // only while it runs; without one, whatever runs is interrupted. The
      // fake checks and interrupts in one step, where ComfyUI's route lets go
      // of the queue's lock between the two, so that its interrupt can land
      // on a prompt that started in between.
      const promptId = Option.filter(Record.get(body.value, "prompt_id"), (id) => Python.truthy(id))
      yield* SubscriptionRef.update(state.prompts, (prompts) =>
        Option.match(promptId, {
          onNone: () => true,
          onSome: (id) => Array.some(prompts.running, (job) => job.promptId === id)
        })
          ? { ...prompts, interrupted: true }
          : prompts
      )
      return empty()
    })
  ),
  HttpRouter.add(
    "POST",
    "/free",
    Effect.gen(function* () {
      const state = yield* FakeState
      const body = yield* recordPost("/free", Freeing)
      yield* Ref.update(state.freed, (isAsked) => isAsked || body.free_memory === true)
      return empty()
    })
  ),
  HttpRouter.add(
    "POST",
    "/history",
    Effect.gen(function* () {
      const state = yield* FakeState
      const body = yield* recordPost("/history", Deletion)
      // As ComfyUI does: ids it does not have are skipped.
      yield* SubscriptionRef.update(state.prompts, (prompts) => ({
        ...prompts,
        history:
          body.clear === true ? [] : Array.filter(prompts.history, ([id]) => !Array.contains(body.delete ?? [], id))
      }))
      return empty()
    })
  ),
  HttpRouter.add(
    "GET",
    "/history",
    Effect.gen(function* () {
      const state = yield* FakeState
      const { history } = yield* SubscriptionRef.get(state.prompts)
      // ComfyUI reads `max_items`, then `offset`, with Python's `int()`, which
      // raises on anything else, so aiohttp answers its plain 500.
      return yield* Effect.match(Effect.all([intParam("max_items"), intParam("offset")]), {
        onFailure: () => serverError,
        onSuccess: ([maxItems, offset]) => historyJson(historyPage(history, maxItems, offset))
      })
    })
  ),
  HttpRouter.add(
    "GET",
    "/history/:promptId",
    Effect.gen(function* () {
      const state = yield* FakeState
      const { promptId = "" } = yield* HttpRouter.params
      const { history } = yield* SubscriptionRef.get(state.prompts)
      return historyJson(Array.filter(history, ([id]) => id === promptId))
    })
  )
)
