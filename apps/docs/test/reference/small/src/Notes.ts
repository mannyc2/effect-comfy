/**
 * Notes by their names. `layer` keeps them in files.
 *
 * @since 0.1.0
 */
import { Context, Effect, FileSystem, Layer, Result, Schema, Stream, String } from "effect"
import { type NoteLocked, NoteNotFound } from "./NoteError.ts"

const isPinned = Schema.optionalKey(Schema.Boolean)

/**
 * A note.
 *
 * @category models
 * @since 0.1.0
 */
export const Note = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1)).annotate({ description: "What it is found by" }),
  text: Schema.String,
  isPinned
})
/**
 * @category models
 * @since 0.1.0
 */
export type Note = typeof Note.Type

/**
 * Reads and writes notes.
 *
 * @category services
 * @since 0.1.0
 */
export class Notes extends Context.Service<
  Notes,
  {
    /** The note of that name. */
    readonly get: (name: string) => Effect.Effect<Note, NoteNotFound>
    readonly count: Effect.Effect<number>
  }
>()("small/Notes") {}

/**
 * Reads a note, see {@link Note}. It is what {@link Notes} has, or a {@link NoteNotFound}.
 *
 * **Example** (A note by its name)
 *
 * ```ts
 * Notes.read("today")
 * ```
 *
 * @category reading
 * @since 0.1.0
 */
export const read = (name: string): Effect.Effect<Note, NoteNotFound | NoteLocked, Notes> =>
  Effect.flatMap(Notes, (notes) => notes.get(name))

/**
 * The lines of a note, as someone writes them.
 *
 * @category reading
 * @since 0.2.0
 */
export const follow = (note: Note): Stream.Stream<string, NoteLocked, Notes | FileSystem.FileSystem> =>
  Stream.fromIterable(String.split(note.text, "\n")).pipe(
    Stream.provideService(FileSystem.FileSystem, FileSystem.makeNoop({}))
  )

/**
 * Reads the text of a file as a note.
 *
 * @category reading
 * @since 0.2.0
 */
export const parse = (text: string): Result.Result<Note, NoteNotFound> =>
  text === "" ? Result.fail(new NoteNotFound({ title: "" })) : Result.succeed({ name: "note", text })

/**
 * Waits for a note that someone writes, before what it is given.
 *
 * @category waiting
 * @since 0.2.0
 */
export const whenFree = <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E | NoteLocked, R | Notes> =>
  Effect.andThen(Notes, self)

/**
 * How many words it has.
 *
 * @category reading
 * @since 0.1.0
 */
export const words = (note: Note, options?: { readonly from?: number }): number =>
  String.split(note.text, " ").length - (options?.from ?? 0)

/**
 * Keeps notes in files.
 *
 * @category layers
 * @since 0.1.0
 */
export const layer: Layer.Layer<Notes, NoteLocked, FileSystem.FileSystem> = Layer.effect(
  Notes,
  Effect.as(
    FileSystem.FileSystem,
    Notes.of({ get: (name) => new NoteNotFound({ title: name }), count: Effect.succeed(0) })
  )
)

/**
 * Keeps notes until the program ends.
 *
 * @category layers
 * @since 0.2.0
 */
export const layerMemory = (notes: ReadonlyArray<Note>): Layer.Layer<Notes> =>
  Layer.succeed(
    Notes,
    Notes.of({ get: (name) => new NoteNotFound({ title: name }), count: Effect.sync(() => notes.length) })
  )

/**
 * For the files beside this one.
 *
 * @internal
 */
export const hidden = 1
