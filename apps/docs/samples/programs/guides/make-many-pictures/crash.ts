// @name night.ts
// @file jobs.json /data/files/jobs-large.json
// @away 127.0.0.1:8188 3400 4600 restarts
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import {
  Array,
  Console,
  Effect,
  FileSystem,
  Layer,
  Predicate,
  Record,
  Schema
} from "effect"
import { KeyValueStore } from "effect/persistence"
import {
  ComfyClient,
  ComfyError,
  ComfyLifecycle,
  ComfySchema
} from "effect-comfy"
import { Comfy } from "./comfy.ts"
import * as Store from "./store.ts"
import { Job, workflowOf } from "./workflow.ts"

const Jobs = Schema.fromJsonString(Schema.Record(Schema.String, Job))

const paint = Effect.fn(function* (name: string, job: Job) {
  const comfy = yield* ComfyClient.ComfyClient
  if ((yield* Store.stateOf(name)) !== "left") {
    return
  }
  const promptId = yield* Store.idOf(name)
  const outputs = yield* ComfySchema.outputsOf(
    comfy("Run", { workflow: workflowOf(job), promptId })
  )
  const [first] = ComfySchema.imagesOf(outputs)
  const image = yield* Effect.fromNullishOr(first)
  yield* Store.finish(name, yield* comfy("GetImage", image))
  yield* Console.log("made", name)
})

const giveUp = Effect.fn(function* (name: string, why: string) {
  yield* Store.finish(name, why)
  yield* Console.error("gave up", name)
})

/** Waits for ComfyUI, if it is only away. */
const isBack = Effect.fn(function* (error: {
  readonly _tag: string
}) {
  const isAway = Schema.is(ComfyError.ComfyRequestError)(error)
    ? ComfyError.isTransient(error)
    : Predicate.isTagged(error, "PromptNotFound")
  if (isAway) {
    yield* Console.error("waiting for ComfyUI")
    yield* ComfyLifecycle.waitUntilReady({ timeout: "12 hours" })
  }
  return isAway
})

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const text = yield* fs.readFileString("jobs.json")
  const jobs = yield* Schema.decodeEffect(Jobs)(text)
  yield* Effect.forEach(
    Record.toEntries(jobs),
    ([name, job]) =>
      paint(name, job).pipe(
        Effect.retry({ while: (error) => isBack(error), times: 5 }),
        Effect.catchTags({
          NoSuchElementError: () =>
            giveUp(name, "It saved no picture"),
          PromptValidationError: (error) =>
            giveUp(name, ComfyError.formatValidationError(error)),
          RunFailed: ({ message }) => giveUp(name, message)
        }),
        Effect.catchTag(
          ["ComfyRequestError", "PromptNotFound", "RunInterrupted"],
          ({ message }) => Console.error("left", name, message)
        )
      ),
    { concurrency: 2 }
  )
  const states = yield* Effect.forEach(Record.keys(jobs), (name) =>
    Store.stateOf(name)
  )
  const counts = Array.map(["made", "failed", "left"], (state) => {
    const those = Array.filter(states, (each) => each === state)
    return `${those.length} ${state}`
  })
  yield* Console.log(Array.join(counts, ", "))
})

const Files = KeyValueStore.layerFileSystem("pictures").pipe(
  Layer.provideMerge(NodeServices.layer)
)

program.pipe(Effect.provide([Comfy, Files]), NodeRuntime.runMain)
