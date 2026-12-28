/**
 * The page's worker: answers what the page asks of its bench, one question
 * after the other. What a person waits for goes first.
 *
 * @since 0.0.0
 */
import { Array, Cause, Effect, Option, Predicate, Queue, Record } from "effect"
import { makeBench } from "./makeBench.ts"
import type { Answer, Question } from "./Studio.ts"

const bench = makeBench()

// The bitmaps in an answer go over to the page instead of being copied.
const bitmapsIn = (value: unknown): ReadonlyArray<ImageBitmap> =>
  Predicate.isObject(value)
    ? Array.filter(Record.values(value), (part): part is ImageBitmap => part instanceof ImageBitmap)
    : []

const answer = ({ args, id, key }: Question): Effect.Effect<Answer> =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the page's side gives each question its own arguments
  (bench[key] as (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown>)(...args).pipe(
    Effect.map((value) => ({ id, value, problem: null })),
    Effect.catchCause((cause) => Effect.succeed({ id, value: null, problem: Cause.pretty(cause) }))
  )

// Laying a try in takes a second or more, and nobody waits for it with a finger on a button. So whatever else was asked
// meanwhile goes first.
const isPatient = ({ key }: Question) => key === "lay"

const work = Effect.gen(function* () {
  const queue = yield* Queue.unbounded<Question>()
  self.addEventListener("message", ({ data }: MessageEvent<Question>) => {
    Queue.offerUnsafe(queue, data)
  })
  let waiting: ReadonlyArray<Question> = []
  return yield* Effect.forever(
    Effect.gen(function* () {
      waiting = [...waiting, ...(waiting.length === 0 ? yield* Queue.takeAll(queue) : yield* Queue.clear(queue))]
      const next = Option.getOrElse(
        Array.findFirst(waiting, (it) => !isPatient(it)),
        () => waiting[0]!
      )
      waiting = Array.filter(waiting, (it) => it !== next)
      const told = yield* answer(next)
      self.postMessage(told, { transfer: [...bitmapsIn(told.value)] })
      // What the page asked during the work comes in now.
      yield* Effect.yieldNow
    })
  )
})

Effect.runFork(work)
