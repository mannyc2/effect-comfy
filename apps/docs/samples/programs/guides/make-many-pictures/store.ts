import { Effect, Option, Predicate, Schema } from "effect"
import { KeyValueStore } from "effect/persistence"
import { ComfySchema } from "effect-comfy"

/** What became of a picture. While its id is there, it is left. */
export const stateOf = Effect.fn(function* (name: string) {
  const files = yield* KeyValueStore.KeyValueStore
  if (yield* files.has(`${name}.id`)) {
    return "left"
  }
  if (yield* files.has(`${name}.png`)) {
    return "made"
  }
  return (yield* files.has(`${name}.txt`)) ? "failed" : "left"
})

const readId = Schema.decodeUnknownOption(ComfySchema.NewPromptId)

/** The id that an earlier try has saved, or a new one, saved now. */
export const idOf = Effect.fn(function* (name: string) {
  const files = yield* KeyValueStore.KeyValueStore
  const saved = readId(yield* files.get(`${name}.id`))
  if (Option.isSome(saved)) {
    return saved.value
  }
  const promptId = yield* ComfySchema.randomPromptId
  yield* files.set(`${name}.id`, promptId)
  return promptId
})

/** Keeps the picture, or why there is none. The id goes last. */
export const finish = Effect.fn(function* (
  name: string,
  result: Uint8Array | string
) {
  const files = yield* KeyValueStore.KeyValueStore
  const ending = Predicate.isString(result) ? "txt" : "png"
  yield* files.set(`${name}.${ending}`, result)
  yield* files.remove(`${name}.id`)
})
