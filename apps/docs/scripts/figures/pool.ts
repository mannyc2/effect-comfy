/** The same prompts on three servers, for each way to choose one. */
import { Array, Effect, FileSystem, Record, Stream, Predicate } from "effect"
import { make } from "../../src/lab/pool/lab.ts"
import { orders } from "../../src/lab/pool/order.ts"
import { Record as PoolRecord } from "../../src/lab/pool/Record.ts"
import type { Router, Seen } from "../../src/lab/pool/Seen.ts"
import { publishData } from "../files.ts"
import { skippingTime } from "./skipping.ts"

/** Of its steps, a run that is over shows only when they began. */
const isShown = (seen: Seen): boolean => !Predicate.isTagged(seen, "Stepped") || seen.step === 1

export const pool = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const pictures = Record.fromEntries(
    yield* Effect.forEach(orders, ({ word }) =>
      Effect.map(fs.readFile(`public/pictures/small/${word}.webp`), (bytes) => [word, bytes] as const)
    )
  )
  const runOf = (router: Router) =>
    Effect.gen(function* () {
      const { run } = yield* make(({ word }) => Effect.orDie(Effect.fromOption(Record.get(pictures, word))))
      return Array.filter(yield* Stream.runCollect(run(router)), (each) => isShown(each))
    }).pipe(Effect.scoped, skippingTime)
  yield* publishData("labs/pool", PoolRecord, { load: yield* runOf("load"), model: yield* runOf("model") })
})
