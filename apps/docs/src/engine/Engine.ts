/**
 * Opens a recipe's workflow again in the browser, with your values in it. The
 * code for that and the workflow's own file load when they are first needed.
 */
import { Cache, Context, Effect, Exit, Layer, Schema } from "effect"
import { Command } from "effect/ui"
import { chunk, DidNotLoad } from "../app/chunk.ts"
import { once } from "../app/once.ts"
import { Arrangement, Doc } from "../data/Doc.ts"
import { PageMissing, Pages } from "../data/Pages.ts"
import { CannotRead } from "../open/files.ts"
import { Changes } from "./changes.ts"

const saysWhy = Schema.is(Schema.Union([DidNotLoad, CannotRead]))
const isMissing = Schema.is(PageMissing)

/** The workflow couldn't be drawn or written with these values. */
export class CannotOpen extends Schema.TaggedError<CannotOpen, { readonly brand: unique symbol }>()("CannotOpen", {
  cause: Schema.Defect()
}) {
  override get message(): string {
    return saysWhy(this.cause)
      ? this.cause.message
      : isMissing(this.cause)
        ? "The workflow’s file did not load."
        : "The workflow can’t be shown or saved with these values."
  }
}

/** What works on one recipe's workflow. */
export interface Opened {
  /** The page's drawing and code of it. */
  readonly draw: (changes: Changes, arrangement: Arrangement) => Effect.Effect<Doc, CannotOpen>
  /** The file, as ComfyUI's editor saves it. */
  readonly write: (changes: Changes, arrangement: Arrangement) => Effect.Effect<unknown, CannotOpen>
}

export class Engine extends Context.Service<
  Engine,
  { readonly open: (id: string) => Effect.Effect<Opened, CannotOpen> }
>()("docs/Engine") {}

const failing = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.mapError(effect, (cause) => new CannotOpen({ cause }))

const layer = Layer.effect(
  Engine,
  Effect.gen(function* () {
    const pages = yield* Pages
    const started = yield* once(
      Effect.flatMap(
        chunk(() => import("./start.ts")),
        ({ start }) => start
      )
    )

    const opened = yield* Cache.makeWith(
      (id: string) =>
        Effect.gen(function* () {
          const [opener, file] = yield* Effect.all([started, pages.read(`recipes/${id}.open`)], {
            concurrency: "unbounded"
          })
          const { draw, write } = yield* opener(file)
          return {
            draw: (changes: Changes, arrangement: Arrangement) => failing(draw(changes, arrangement)),
            write: (changes: Changes, arrangement: Arrangement) => failing(write(changes, arrangement))
          }
        }).pipe(failing),
      // A failure is not kept, so that the next one to ask tries again.
      { capacity: 8, timeToLive: (exit) => (Exit.isSuccess(exit) ? "Infinity" : 0) }
    )
    return Engine.of({ open: (id) => Cache.get(opened, id) })
  })
)

/** Draws the workflow with these values. Only the last one asked for is drawn. */
export class Reopen extends Command.Service<Reopen>()("docs/Reopen", {
  args: { id: Schema.String, changes: Changes, arrangement: Arrangement },
  success: Doc,
  error: CannotOpen,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Engine,
      ({ open }) =>
        ({ arrangement, changes, id }) =>
          Effect.flatMap(open(id), ({ draw }) => draw(changes, arrangement))
    )
  )
}

/** Writes the workflow's file with these values, and the nodes where they are on the page. */
export class WriteFile extends Command.Service<WriteFile>()("docs/WriteFile", {
  args: { id: Schema.String, changes: Changes, arrangement: Arrangement },
  success: Schema.Unknown,
  error: CannotOpen,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Engine,
      ({ open }) =>
        ({ arrangement, changes, id }) =>
          Effect.flatMap(open(id), ({ write }) => write(changes, arrangement))
    )
  )
}

/** Loads what the first change would have to wait for. */
export class WarmUp extends Command.Service<WarmUp>()("docs/WarmUp", { args: { id: Schema.String } }) {
  static readonly layer = this.toLayer(
    Effect.map(
      Engine,
      ({ open }) =>
        ({ id }) =>
          Effect.ignore(open(id))
    )
  )
}

/** What the pages ask an engine for. */
export const commands = Layer.mergeAll(Reopen.layer, WriteFile.layer, WarmUp.layer)

/** For the workflows of this site. */
export const engineLayer = Layer.provide(commands, layer)
