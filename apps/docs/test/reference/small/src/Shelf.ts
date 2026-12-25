/**
 * Where notes are kept.
 *
 * @since 0.2.0
 */
import { Context, Data, type Effect, type Stream } from "effect"
import { NoteLocked } from "./NoteError.ts"
import * as Parts from "./parts.ts"

/**
 * The folder with the notes.
 *
 * @category services
 * @since 0.2.0
 */
export class Files extends Context.Reference<string>("small/Files", { defaultValue: () => "notes" }) {}

/**
 * Where something is kept. A `Note` hangs on the wall, in `Files` are the others.
 *
 * @category models
 * @since 0.2.0
 */
export type Place = Data.TaggedEnum<{
  /** For all to see. */
  Note: { readonly height: number }
  Drawer: {}
}>
/**
 * @category models
 * @since 0.2.0
 */
export const Place = Data.taggedEnum<Place>()

/**
 * How a note is drawn.
 *
 * @category models
 * @since 0.2.0
 */
export const Look = Parts.Look

/**
 * Fails when someone else is writing the note.
 *
 * @category waiting
 * @since 0.2.0
 */
export const unlessLocked: {
  <A, E, R>(self: Effect.Effect<A, E, R>, title: string): Effect.Effect<A, E | NoteLocked, R>
  <A, E, R>(self: Stream.Stream<A, E, R>, title: string): Stream.Stream<A, E | NoteLocked, R>
} = (_self: unknown, title: string): never => {
  // oxlint-disable-next-line effect/noThrowStatement -- nobody runs it, and only what never returns fits both signatures
  throw new NoteLocked({ title })
}

/**
 * The number of the next note.
 *
 * @category reading
 * @since 0.2.0
 */
export const next = (last = 0): number => last + 1
