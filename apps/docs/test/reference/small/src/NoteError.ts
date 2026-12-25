/**
 * What can go wrong with a note.
 *
 * @since 0.1.0
 */
import { Schema } from "effect"

/**
 * There is no note by that name. Nothing was changed.
 *
 * @category errors
 * @since 0.1.0
 */
export class NoteNotFound extends Schema.TaggedError<NoteNotFound, { readonly brand: unique symbol }>()(
  "NoteNotFound",
  {
    /** The name that was asked for. */
    title: Schema.String
  }
) {}

/**
 * Someone else is writing the note. Try again with `Effect.retry`.
 *
 * @category errors
 * @since 0.2.0
 */
export class NoteLocked extends Schema.TaggedError<NoteLocked, { readonly brand: unique symbol }>()("NoteLocked", {
  title: Schema.String,
  by: Schema.optional(Schema.String)
}) {}
