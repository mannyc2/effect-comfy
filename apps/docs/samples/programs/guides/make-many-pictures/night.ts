// @name night.ts
// @file jobs.json /data/files/jobs-large.json
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import {
  Array,
  Console,
  Effect,
  FileSystem,
  Layer,
  Option,
  Predicate,
  Record,
  Schema,
  String
} from "effect"
import { KeyValueStore } from "effect/persistence"
import {
  ComfyClient,
  ComfyError,
  ComfyLifecycle,
  ComfySchema
} from "effect-comfy"
import { Comfy } from "./comfy.ts"
import { Poster, workflowOf } from "./workflow.ts"

const Jobs = Schema.fromJsonString(
  Schema.Record(Schema.String, Poster)
)

/** Whether another try can work, once ComfyUI is there again. */
const isPassing = (error: { readonly _tag: string }) =>
  Schema.is(ComfyError.ComfyRequestError)(error)
    ? ComfyError.isTransient(error)
    : Predicate.isTagged(error, "PromptNotFound") ||
      Predicate.isTagged(error, "RunInterrupted")

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem
  const ids = KeyValueStore.toSchemaStore(
    yield* KeyValueStore.KeyValueStore,
    ComfySchema.NewPromptId
  )

  const isLeft = Effect.fn(function* (name: string) {
    const isMade = yield* fs.exists(`pictures/${name}.png`)
    const isGivenUp = yield* fs.exists(`pictures/${name}.txt`)
    return (yield* ids.has(name)) || !(isMade || isGivenUp)
  })

  const paint = Effect.fn(function* (
    name: string,
    poster: typeof Poster.Type
  ) {
    const known = yield* ids.get(name)
    const promptId = Option.isSome(known)
      ? known.value
      : yield* ComfySchema.randomPromptId
    yield* ids.set(name, promptId)
    const outputs = yield* ComfySchema.outputsOf(
      comfy("Run", { workflow: workflowOf(poster), promptId })
    )
    for (const image of ComfySchema.imagesOf(outputs)) {
      const bytes = yield* comfy("GetImage", image)
      yield* fs.writeFile(`pictures/${name}.png`, bytes)
    }
    yield* ids.remove(name)
    yield* Console.log("made", name)
  })

  const giveUp = Effect.fn(function* (name: string, why: string) {
    yield* fs.writeFileString(`pictures/${name}.txt`, why)
    yield* ids.remove(name)
    yield* Console.error("gave up", name)
  })

  const jobs = yield* fs
    .readFileString("jobs.json")
    .pipe(Effect.flatMap((text) => Schema.decodeEffect(Jobs)(text)))
  yield* fs.makeDirectory("pictures", { recursive: true })
  const left = yield* Effect.filter(Record.toEntries(jobs), ([name]) =>
    isLeft(name)
  )

  yield* Effect.forEach(
    left,
    ([name, poster]) =>
      paint(name, poster).pipe(
        Effect.tapErrorTag(
          ["ComfyRequestError", "PromptNotFound"],
          (error) =>
            isPassing(error)
              ? ComfyLifecycle.waitUntilReady({ timeout: "1 hour" })
              : Effect.void
        ),
        Effect.retry({ while: (error) => isPassing(error), times: 5 }),
        Effect.catchTag("PromptValidationError", (error) =>
          giveUp(name, ComfyError.formatValidationError(error))
        ),
        Effect.catchTag(
          ["RunFailed", "PromptNotFound", "RunInterrupted"],
          ({ message }) => giveUp(name, message)
        )
      ),
    { concurrency: 2 }
  )

  const files = yield* fs.readDirectory("pictures")
  const made = Array.filter(files, (file) =>
    String.endsWith(file, ".png")
  ).length
  yield* Console.log(made, "made,", files.length - made, "failed")
})

const Files = KeyValueStore.layerFileSystem("ids").pipe(
  Layer.provideMerge(NodeServices.layer)
)

program.pipe(
  Effect.provide([Comfy, Files]),
  NodeRuntime.runMain
)
