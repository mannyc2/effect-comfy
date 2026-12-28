// @name night.ts
// @file photos/lighthouse.webp /pictures/storm.webp
// @file photos/sailboat.webp /pictures/sail.webp
// @open photo.ts
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import {
  Array,
  Console,
  Effect,
  FileSystem,
  Layer,
  Predicate,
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
import { workflowOf } from "./photo.ts"
import * as Store from "./store.ts"

const isPhoto = /\.(png|jpe?g|webp)$/i

const paint = Effect.fn(function* (name: string) {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem
  if ((yield* Store.stateOf(name)) !== "left") {
    return
  }
  const promptId = yield* Store.idOf(name)
  const photo = yield* comfy("UploadImage", {
    image: yield* fs.readFile(`photos/${name}`),
    filename: name
  })
  const workflow = workflowOf(ComfySchema.filePath(photo))
  const outputs = yield* ComfySchema.outputsOf(
    comfy("Run", { workflow, promptId })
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
  const files = yield* fs.readDirectory("photos")
  const names = Array.filter(files, (file) => isPhoto.test(file))
  const others = Array.difference(files, names)
  if (Array.isReadonlyArrayNonEmpty(others)) {
    yield* Console.error("skipped", others)
  }
  yield* Effect.forEach(
    names,
    (name) =>
      paint(name).pipe(
        Effect.retry({ while: (error) => isBack(error), times: 5 }),
        Effect.catchTags({
          NoSuchElementError: () =>
            giveUp(name, "It saved no picture"),
          PromptValidationError: (error) =>
            giveUp(name, ComfyError.formatValidationError(error)),
          RunFailed: ({ message }) => giveUp(name, message)
        }),
        Effect.catchTag(
          [
            "ComfyRequestError",
            "PlatformError",
            "PromptNotFound",
            "RunInterrupted"
          ],
          ({ message }) => Console.error("left", name, message)
        )
      ),
    { concurrency: 2 }
  )
  const states = yield* Effect.forEach(names, (name) =>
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
