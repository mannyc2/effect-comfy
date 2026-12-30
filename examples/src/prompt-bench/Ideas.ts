/**
 * Benchmark ideas: self-written requests with concrete yes/no checklists and
 * canvas dimensions (multiples of 16, so all four models accept them).
 *
 * The 50 checked-in ideas in `public-ideas.json` are the public half (25 short
 * under 20 words, 25 detailed). A hidden half stays outside the repository and
 * is passed via `--ideas <path>` when deciding whether a skill change truly
 * generalized.
 */
import { Array, Effect, FileSystem, Path, Schema, String } from "effect"

const MultipleOf16 = Schema.Int.check(
  Schema.isBetween({ minimum: 256, maximum: 2048 }),
  Schema.makeFilter((n) => n % 16 === 0 || `Expected a multiple of 16, got ${n}`)
)

export const Idea = Schema.Struct({
  id: Schema.NonEmptyString,
  prompt: Schema.NonEmptyString,
  checks: Schema.NonEmptyArray(Schema.NonEmptyString),
  width: MultipleOf16,
  height: MultipleOf16
})
export type Idea = typeof Idea.Type

export const IdeaList = Schema.NonEmptyArray(Idea)

/** Word count of a prompt, used to verify the short (< 20 words) / detailed split. */
export const wordCount = (prompt: string): number =>
  Array.filter(String.split(String.trim(prompt), /\s+/u), (word) => !String.isEmpty(word)).length

const decodeIdeas = Schema.decodeUnknownEffect(Schema.fromJsonString(IdeaList))

/** Loads and validates an ideas JSON file (the public 50 or a private hidden split). */
export const loadIdeas = Effect.fnUntraced(function* (filePath: string) {
  const fs = yield* FileSystem.FileSystem
  const text = yield* fs.readFileString(filePath)
  return yield* decodeIdeas(text)
})

/** Loads the 50 public ideas checked into `examples/src/prompt-bench/public-ideas.json`. */
export const loadPublicIdeas = Effect.gen(function* () {
  const path = yield* Path.Path
  const file = yield* path.fromFileUrl(new URL("./public-ideas.json", import.meta.url))
  return yield* loadIdeas(file)
})
