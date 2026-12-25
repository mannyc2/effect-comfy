/** Where any part of the site puts a file that someone wants opened. `Drops.ts` takes it from there. */
import { Context, Effect, Layer, PubSub, Schema, Stream } from "effect"
import { Command } from "effect/ui"

export class Inbox extends Context.Service<
  Inbox,
  { readonly put: (file: File) => Effect.Effect<void>; readonly files: Stream.Stream<File> }
>()("docs/open/Inbox") {}

export class OpenFile extends Command.Service<OpenFile>()("docs/open/OpenFile", {
  args: { file: Schema.instanceOf(File) }
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Inbox,
      ({ put }) =>
        ({ file }) =>
          put(file)
    )
  )
}

export const layer = OpenFile.layer.pipe(
  Layer.provideMerge(
    Layer.effect(
      Inbox,
      Effect.map(PubSub.unbounded<File>(), (files) =>
        Inbox.of({ put: (file) => PubSub.publish(files, file), files: Stream.fromPubSub(files) })
      )
    )
  )
)
