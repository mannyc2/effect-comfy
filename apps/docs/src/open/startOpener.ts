/** The worker that opens workflows and the shelf that keeps them, as one. */
import { BrowserWorker } from "@effect/platform-browser"
import { Array, Cache, Clock, Context, Effect, Exit, Layer, Schema } from "effect"
import { RpcClient, RpcClientError } from "effect/rpc"
import { HtmlFiles } from "effect/ui/html"
import type { Arrangement, Doc, Level } from "../data/Doc.ts"
import type { RecipePage } from "../data/RecipePage.ts"
import type { Changes } from "../engine/changes.ts"
import { CannotRead, type Handed } from "./files.ts"
import { NotHere } from "./Opener.ts"
import { type Given, itsPicture, noPicture, type NotOpen, Opening } from "./Opening.ts"
import * as Shelves from "./Shelf.ts"

// It starts with the first file, since it takes megabytes to load.
const protocol = RpcClient.layerProtocolWorker({ minSize: 0, maxSize: 1, timeToLive: "10 minutes" }).pipe(
  Layer.provide(
    BrowserWorker.layer(() => new Worker(new URL("./open.worker.ts", import.meta.url), { type: "module" }))
  ),
  Layer.orDie
)

const lost = new CannotRead({ reason: "The part of this page that opens files has stopped. Reload the page." })

// Far more than a picture that ComfyUI makes. Someone can drop a film of any size, and it would be read whole.
const mostBytes = 256 * 1024 ** 2

/** The drawing has a stand-in for the picture that a file came with. In the page it is at an address of its own. */
const withPicture = (doc: Doc, href: string): Doc => {
  const own = (level: Level): Level =>
    level.result === undefined
      ? level
      : {
          ...level,
          result: {
            ...level.result,
            href: level.result.href === itsPicture ? href : level.result.href === noPicture ? "" : level.result.href
          }
        }
  const [first, ...rest] = doc.levels
  return { ...doc, levels: [own(first), ...Array.map(rest, (each) => own(each))] }
}

// Whatever keeps the worker from answering, someone can only load the page again.
const heard = <A, E>(self: Effect.Effect<A, E | RpcClientError.RpcClientError>) =>
  Effect.catchDefect(
    Effect.catchIf(
      self,
      (error) => Schema.is(RpcClientError.RpcClientError)(error),
      () => Effect.fail(lost)
    ),
    () => Effect.fail(lost)
  )

export const start = Effect.gen(function* () {
  const context = yield* Layer.build(Layer.merge(protocol, Shelves.layer))
  const shelf = Context.get(context, Shelves.Shelf)
  const client = yield* Effect.provide(RpcClient.make(Opening), context)
  // Each picture has one address, for as long as the site is open.
  const addresses = yield* Effect.acquireRelease(
    Effect.sync(() => new Map<string, string>()),
    (all) =>
      Effect.sync(() => {
        for (const href of all.values()) {
          URL.revokeObjectURL(href)
        }
      })
  )
  const addressOf = (id: string): string => addresses.get(id) ?? ""
  const held = (id: string, { bytes }: Given): void => {
    if (!addresses.has(id)) {
      addresses.set(id, URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "image/png" })))
    }
  }

  const opened = (given: Given) =>
    Effect.map(heard(client.Open(given)), ({ card, page }) => {
      if (page.opened?.isResult === true) {
        held(card.id, given)
      }
      return { card, page: { ...page, doc: withPicture(page.doc, addressOf(card.id)) } satisfies RecipePage }
    })
  const open = Effect.fnUntraced(function* (id: string) {
    const given = yield* Effect.flatMap(shelf.given(id), (found) =>
      Effect.mapError(Effect.fromOption(found), () => new NotHere({ id }))
    )
    return (yield* opened(given)).page
  })
  const pages = yield* Cache.makeWith((id: string) => open(id), {
    capacity: 12,
    // What failed is tried again by whoever asks next.
    timeToLive: (exit) => (Exit.isSuccess(exit) ? "Infinity" : 0)
  })

  /** Asks the worker for something about a workflow, which it has to open again if it was stopped since. */
  const asked = <A>(id: string, request: Effect.Effect<A, NotOpen | CannotRead>) =>
    Effect.andThen(
      Cache.get(pages, id),
      Effect.catchTag(request, "NotOpen", () =>
        Effect.andThen(
          open(id),
          Effect.catchTag(request, "NotOpen", () => Effect.fail(lost))
        )
      )
    )

  return {
    cards: shelf.cards,
    forget: (id: string) => Effect.andThen(shelf.forget(id), Cache.invalidate(pages, id)),
    page: (id: string) => Cache.get(pages, id),
    take: Effect.fnUntraced(function* ({ file, isOnDisk }: Handed) {
      if (file.size > mostBytes) {
        return yield* new CannotRead({ reason: "This site opens files of up to 256 MB, and this one is larger." })
      }
      const bytes = yield* Effect.mapError(
        HtmlFiles.readAsBytes(file),
        () => new CannotRead({ reason: "Your browser could not read this file." })
      )
      const given: Given = { name: file.name, isOnDisk, bytes, at: yield* Clock.currentTimeMillis }
      const { card, page } = yield* opened(given)
      yield* shelf.keep(card, given)
      yield* Cache.set(pages, card.id, page)
      return card
    }),
    draw: Effect.fnUntraced(function* (id: string, changes: Changes, arrangement: Arrangement) {
      const { doc, tidy } = yield* asked(id, heard(client.Draw({ id, changes, arrangement })))
      if (tidy !== undefined) {
        yield* shelf.place(id, tidy)
      }
      return withPicture(doc, addressOf(id))
    }),
    write: (id: string, changes: Changes, arrangement: Arrangement) =>
      asked(id, heard(client.Write({ id, changes, arrangement })))
  }
})
