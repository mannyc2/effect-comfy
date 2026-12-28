/** What the pages ask for around the workflows that someone opens here. */
import { Effect, Layer, Schema, Stream, String } from "effect"
import { Command, Query } from "effect/ui"
import { Card } from "../data/Opened.ts"
import { RecipePage } from "../data/RecipePage.ts"
import { CannotOpen, commands, Engine } from "../engine/Engine.ts"
import { CannotRead, Handed } from "./files.ts"
import { NotHere, Opener } from "./Opener.ts"

/** For what is asked of the workflows that are opened here: another answer once there is one more, or one less. */
export const Shelved = Query.Tag("docs/open/Shelf")

/** Opens a file, and puts it on the shelf. Of several, the last one counts. */
export class TakeFile extends Command.Service<TakeFile>()("docs/open/TakeFile", {
  args: Handed.fields,
  success: Card,
  error: CannotRead,
  mode: "switch",
  invalidates: () => [Shelved]
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Opener,
      ({ take }) =>
        (handed) =>
          take(handed)
    )
  )
}

/** Takes one off the shelf. */
export class Forget extends Command.Service<Forget>()("docs/open/Forget", {
  args: { id: Schema.String },
  invalidates: () => [Shelved]
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Opener,
      ({ forget }) =>
        ({ id }) =>
          forget(id)
    )
  )
}

/** Shows a picture from someone's disk before anything has read it, for as long as nobody stops this. */
export const Glimpse = Command.make(
  "docs/open/Glimpse",
  { args: { file: Schema.instanceOf(File) }, stream: true },
  ({ file }) =>
    String.startsWith(file.type, "image/")
      ? Stream.unwrap(
          Effect.map(
            Effect.acquireRelease(
              Effect.sync(() => URL.createObjectURL(file)),
              (href) => Effect.sync(() => URL.revokeObjectURL(href))
            ),
            (href) => Stream.concat(Stream.succeed(href), Stream.never)
          )
        )
      : Stream.empty
)

/** What the page of an opened workflow shows. */
export class GetOpened extends Query.Service<GetOpened>()("docs/open/GetOpened", {
  args: { id: Schema.String },
  success: RecipePage,
  error: Schema.Union([NotHere, CannotRead]),
  staleTime: "Infinity",
  // One that wasn't there is, once someone opens it again.
  tags: [Shelved]
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Opener,
      ({ page }) =>
        ({ id }) =>
          page(id)
    )
  )
}

export class GetShelf extends Query.Service<GetShelf>()("docs/open/GetShelf", {
  success: Schema.Array(Card),
  error: CannotRead,
  staleTime: 0,
  tags: [Shelved]
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Opener,
      ({ cards }) =>
        () =>
          cards
    )
  )
}

const failing = <A>(self: Effect.Effect<A, NotHere | CannotRead>) =>
  Effect.mapError(self, (cause) => new CannotOpen({ cause }))

const engine = Layer.effect(
  Engine,
  Effect.map(Opener, ({ draw, write }) =>
    Engine.of({
      open: (id) =>
        Effect.succeed({
          draw: (changes, arrangement) => failing(draw(id, changes, arrangement)),
          write: (changes, arrangement) => failing(write(id, changes, arrangement))
        })
    })
  )
)

/** What a workbench asks for, of the workflows that are opened here. The site's own have the same commands with another engine. */
export const engineLayer = Layer.provide(Layer.fresh(commands), engine)
