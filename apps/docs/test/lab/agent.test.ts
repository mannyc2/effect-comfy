import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, Stream, String } from "effect"
import { Base64 } from "effect/encoding"
import { Samples } from "effect-comfy/testing"
import { DidNotLoad } from "../../src/app/chunk.ts"
import * as Lab from "../../src/lab/agent/lab.ts"
import type { Seen } from "../../src/lab/agent/Seen.ts"
import { isOver, storyOf } from "../../src/lab/agent/story.ts"
import { skippingTime } from "../../scripts/figures/skipping.ts"

const picture = Samples.png()

const ask = { wish: "planet", picked: ["prompt", "width"] } as const

/** What comes of the question, with this for every picture. */
const askedWith = (loaded: Effect.Effect<Uint8Array, DidNotLoad>) => {
  const files: Array<string> = []
  return Effect.gen(function* () {
    const { run } = yield* Lab.make((file) => {
      files.push(file)
      return loaded
    })
    const seen: ReadonlyArray<Seen> = yield* Stream.runCollect(run(ask))
    return { files, seen, story: storyOf(seen) }
  }).pipe(Effect.scoped, skippingTime)
}

describe("the agent", () => {
  it.live("sends what it may set, hears of each step, and has the picture in the answer", () =>
    Effect.gen(function* () {
      const { files, seen, story } = yield* askedWith(Effect.succeed(picture))
      assert.deepStrictEqual(Option.getOrThrow(story.sent), {
        prompt: "a ringed planet over the mountains, starry night",
        width: 832
      })
      const { of, step } = Option.getOrThrow(story.steps)
      assert.strictEqual(step, of)
      // Before the answer, it is at work.
      const before = storyOf(Array.dropRight(seen, 1))
      assert.isTrue(Option.isSome(before.node))
      assert.isFalse(isOver(before))
      assert.isTrue(isOver(story))
      assert.isTrue(Option.isNone(story.node))
      assert.strictEqual(Option.getOrThrow(story.picture).width, 832)
      assert.isTrue(String.endsWith(Option.getOrThrow(story.picture).href, `;base64,${Base64.encode(picture)}`))
      assert.strictEqual(files.length, 1)
    })
  )

  it.live("says that the picture did not load, instead of waiting for it", () =>
    Effect.gen(function* () {
      const lost = new DidNotLoad({ cause: "offline" })
      const { story } = yield* askedWith(Effect.fail(lost))
      assert.isTrue(isOver(story))
      assert.isTrue(Option.isNone(story.picture))
      assert.strictEqual(Option.getOrThrow(story.failure), lost.message)
    })
  )
})
