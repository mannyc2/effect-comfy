/**
 * The page's side of its worker, and the pictures the page can draw.
 *
 * @since 0.0.0
 */
import { Context, Effect, Layer, Schema } from "effect"
import type { Bench } from "./Bench.ts"

/**
 * A question to the worker.
 *
 * @since 0.0.0
 * @category models
 */
export interface Question {
  readonly id: number
  readonly key: keyof Bench
  readonly args: ReadonlyArray<unknown>
}

/**
 * Its answer: a value, or what went wrong.
 *
 * @since 0.0.0
 * @category models
 */
export interface Answer {
  readonly id: number
  readonly value: unknown
  readonly problem: string | null
}

/**
 * The worker could not do what it was asked.
 *
 * @since 0.0.0
 * @category errors
 */
export class BenchBroke extends Schema.TaggedError<BenchBroke, { readonly brand: unique symbol }>()("BenchBroke", {
  asked: Schema.String,
  message: Schema.String
}) {}

type Value<Key extends keyof Bench> = Effect.Success<ReturnType<Bench[Key]>>

/**
 * Asks the worker, and keeps the pictures that the page draws by name: `photo`,
 * and for each try `patch:<id>`, `changed:<id>` and `sketch:<id>`. The
 * page's state holds only the names.
 *
 * @since 0.0.0
 * @category services
 */
export class Studio extends Context.Service<
  Studio,
  {
    readonly ask: <Key extends keyof Bench>(
      key: Key,
      ...args: Parameters<Bench[Key]>
    ) => Effect.Effect<Value<Key>, BenchBroke>
    readonly hold: (name: string, picture: ImageBitmap) => Effect.Effect<void>
    readonly look: (name: string) => ImageBitmap | undefined
    readonly drop: (name: string) => Effect.Effect<void>
    /** Calls `listener` whenever a picture came or went, until the scope closes. */
    readonly watch: (listener: (name: string) => void) => () => void
  }
>()("retouch/page/Studio") {
  static readonly layer = Layer.effect(
    Studio,
    Effect.gen(function* () {
      const worker = yield* Effect.acquireRelease(
        Effect.sync(() => new Worker("/worker.js", { type: "module" })),
        (it) => Effect.sync(() => it.terminate())
      )
      const waiting = new Map<number, (answer: Answer) => void>()
      const pictures = new Map<string, ImageBitmap>()
      const listeners = new Set<(name: string) => void>()
      let asked = 0
      worker.addEventListener("message", ({ data }: MessageEvent<Answer>) => {
        waiting.get(data.id)?.(data)
        waiting.delete(data.id)
      })
      // A worker that died answers nothing more, and every question would wait for ever.
      let died: string | undefined
      worker.addEventListener("error", ({ message }) => {
        died = message
        waiting.forEach((resume, id) => resume({ id, value: null, problem: message }))
        waiting.clear()
      })
      const tell = (name: string) => listeners.forEach((listener) => listener(name))
      return Studio.of({
        ask: (key, ...args) =>
          Effect.callback((resume) => {
            if (died !== undefined) {
              resume(Effect.fail(new BenchBroke({ asked: key, message: died })))
              return
            }
            const id = ++asked
            waiting.set(id, ({ problem, value }) =>
              resume(
                problem === null
                  ? // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the worker answers each question with its own kind of value
                    Effect.succeed(value as Value<typeof key>)
                  : Effect.fail(new BenchBroke({ asked: key, message: problem }))
              )
            )
            const question: Question = { id, key, args }
            // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker has no origin to name
            worker.postMessage(question)
          }),
        hold: (name, picture) =>
          Effect.sync(() => {
            pictures.get(name)?.close()
            pictures.set(name, picture)
            tell(name)
          }),
        look: (name) => pictures.get(name),
        drop: (name) =>
          Effect.sync(() => {
            pictures.get(name)?.close()
            pictures.delete(name)
            tell(name)
          }),
        watch: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        }
      })
    })
  )
}
