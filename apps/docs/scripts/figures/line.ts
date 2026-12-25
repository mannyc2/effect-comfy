/** A run whose cable someone pulls a while into it, and puts back in before the picture is done. */
import { Effect, FileSystem, Stream } from "effect"
import { make } from "../../src/lab/line/lab.ts"
import { picture } from "../../src/lab/line/picture.ts"
import { Record } from "../../src/lab/line/Record.ts"
import { storyOf } from "../../src/lab/line/story.ts"
import { drawBoth } from "../../src/lab/line/told.ts"
import { publishData } from "../files.ts"
import { skippingTime } from "./skipping.ts"

export const line = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const bytes = yield* fs.readFile(`public${picture}`)
  const seen = yield* Effect.gen(function* () {
    const { move, run } = yield* make({ href: picture, bytes: Effect.succeed(bytes) })
    yield* move(0, false).pipe(
      Effect.delay("3 seconds"),
      Effect.andThen(Effect.delay(move(0, true), "1.8 seconds")),
      Effect.forkScoped({ startImmediately: true })
    )
    return yield* Stream.runCollect(run())
  }).pipe(Effect.scoped, skippingTime)
  yield* publishData("labs/line", Record, { seen, drawings: yield* drawBoth(storyOf(seen).rows) })
})
