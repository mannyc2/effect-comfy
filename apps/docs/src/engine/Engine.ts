/**
 * Opens a recipe's workflow again in the browser, with your values in it. The
 * code for that and the workflow's own file load when they are first needed.
 */
import { Cache, Context, Effect, Layer, Schema } from "effect"
import { Command, Query } from "effect/ui"
import { NodeSpec } from "effect-comfy/workflow"
import { once } from "../app/once.ts"
import { Arrangement, Doc } from "../data/Doc.ts"
import { Pages } from "../data/Pages.ts"
import { Changes } from "./changes.ts"

/** The workflow couldn't be drawn or written with these values. */
export class CannotOpen extends Schema.TaggedError<CannotOpen, { readonly brand: unique symbol }>()("CannotOpen", {
  cause: Schema.Defect()
}) {}

/** What works on one recipe's workflow. */
export interface Opened {
  /** The page's drawing and code of it. */
  readonly draw: (changes: Changes, arrangement: Arrangement) => Effect.Effect<Doc, CannotOpen>
  /** The file, as ComfyUI's editor saves it. */
  readonly write: (changes: Changes, arrangement: Arrangement) => Effect.Effect<unknown, CannotOpen>
  /** The classes of its nodes. */
  readonly definitions: Effect.Effect<NodeSpec.ObjectInfo, CannotOpen>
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
        Effect.promise(() => import("./start.ts")),
        ({ start }) => start
      )
    )

    const opened = yield* Cache.make({
      capacity: 8,
      lookup: (id: string) =>
        Effect.gen(function* () {
          const [opener, file] = yield* Effect.all([started, pages.read(`recipes/${id}.open`)], {
            concurrency: "unbounded"
          })
          const { definitions, draw, write } = yield* opener(file)
          return {
            definitions: Effect.succeed(definitions),
            draw: (changes: Changes, arrangement: Arrangement) => failing(draw(changes, arrangement)),
            write: (changes: Changes, arrangement: Arrangement) => failing(write(changes, arrangement))
          }
        }).pipe(failing)
    })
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

/** What ComfyUI says of the workflow's nodes, for what draws it from its file. */
export class GetDefinitions extends Query.Service<GetDefinitions>()("docs/GetDefinitions", {
  args: { id: Schema.String },
  success: NodeSpec.ObjectInfo,
  error: CannotOpen,
  staleTime: "Infinity"
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Engine,
      ({ open }) =>
        ({ id }) =>
          Effect.flatMap(open(id), ({ definitions }) => definitions)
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
export const commands = Layer.mergeAll(Reopen.layer, WriteFile.layer, GetDefinitions.layer, WarmUp.layer)

/** For the workflows of this site. */
export const engineLayer = Layer.provide(commands, layer)
