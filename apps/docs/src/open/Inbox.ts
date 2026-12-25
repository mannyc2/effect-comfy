/** Where any part of the site puts a file that someone wants opened. `Drops.ts` takes it from there. */
import { Context, Effect, Layer, PubSub, Schema, Stream } from "effect"
import { Command } from "effect/ui"
import type { Handed } from "./files.ts"

export class Inbox extends Context.Service<
  Inbox,
  { readonly put: (handed: Handed) => Effect.Effect<void>; readonly files: Stream.Stream<Handed> }
>()("docs/open/Inbox") {}

/** Opens one that someone chose from their disk. */
export class OpenFile extends Command.Service<OpenFile>()("docs/open/OpenFile", {
  args: { file: Schema.instanceOf(File) }
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Inbox,
      ({ put }) =>
        ({ file }) =>
          put({ file, isOnDisk: true })
    )
  )
}

export const layer = OpenFile.layer.pipe(
  Layer.provideMerge(
    Layer.effect(
      Inbox,
      Effect.map(PubSub.unbounded<Handed>(), (files) =>
        Inbox.of({ put: (handed) => PubSub.publish(files, handed), files: Stream.fromPubSub(files) })
      )
    )
  )
)
