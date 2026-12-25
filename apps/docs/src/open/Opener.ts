/**
 * Opens workflows for the pages, and keeps them on a shelf in the browser.
 * What does it is loaded when the first file comes, or when a page shows one.
 */
import { Context, Effect, Layer, Schema } from "effect"
import { chunk, type DidNotLoad } from "../app/chunk.ts"
import { once } from "../app/once.ts"
import type { Arrangement, Doc } from "../data/Doc.ts"
import type { Card } from "../data/Opened.ts"
import type { RecipePage } from "../data/RecipePage.ts"
import type { Changes } from "../engine/changes.ts"
import { CannotRead, type Handed } from "./files.ts"

/** It isn't on the shelf: another browser has it, or someone took it off. */
export class NotHere extends Schema.TaggedError<NotHere, { readonly brand: unique symbol }>()("NotHere", {
  id: Schema.String
}) {}

export class Opener extends Context.Service<
  Opener,
  {
    /** Opens a file, and puts it on the shelf. */
    readonly take: (handed: Handed) => Effect.Effect<Card, CannotRead>
    /** What the page of one shows. */
    readonly page: (id: string) => Effect.Effect<RecipePage, NotHere | CannotRead>
    readonly draw: (id: string, changes: Changes, arrangement: Arrangement) => Effect.Effect<Doc, NotHere | CannotRead>
    /** Its file, as ComfyUI's editor saves it. */
    readonly write: (
      id: string,
      changes: Changes,
      arrangement: Arrangement
    ) => Effect.Effect<unknown, NotHere | CannotRead>
    readonly cards: Effect.Effect<ReadonlyArray<Card>, CannotRead>
    readonly forget: (id: string) => Effect.Effect<void>
  }
>()("docs/open/Opener") {}

const unloaded = ({ message }: DidNotLoad) => new CannotRead({ reason: message })

export const layer = Layer.effect(
  Opener,
  Effect.gen(function* () {
    const started = yield* once(
      Effect.flatMap(
        Effect.mapError(
          chunk(() => import("./startOpener.ts")),
          (error) => unloaded(error)
        ),
        ({ start }) => start
      )
    )
    return Opener.of({
      take: (handed) => Effect.flatMap(started, ({ take }) => take(handed)),
      page: (id) => Effect.flatMap(started, ({ page }) => page(id)),
      draw: (id, changes, arrangement) => Effect.flatMap(started, ({ draw }) => draw(id, changes, arrangement)),
      write: (id, changes, arrangement) => Effect.flatMap(started, ({ write }) => write(id, changes, arrangement)),
      cards: Effect.flatMap(started, ({ cards }) => cards),
      // What didn't load has shown no card to take off.
      forget: (id) => Effect.ignore(Effect.flatMap(started, ({ forget }) => forget(id)))
    })
  })
)

/** On a server, where nobody opens anything. */
export const layerNone = Layer.succeed(
  Opener,
  Opener.of({
    take: () => Effect.never,
    page: (id) => Effect.fail(new NotHere({ id })),
    draw: (id) => Effect.fail(new NotHere({ id })),
    write: (id) => Effect.fail(new NotHere({ id })),
    cards: Effect.succeed([]),
    forget: () => Effect.void
  })
)
