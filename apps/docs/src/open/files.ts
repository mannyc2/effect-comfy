/** What a page knows of a file that someone opens, before anything reads it. */
import { Schema, String } from "effect"

/** The file has no workflow in it that this site can show. */
export class CannotRead extends Schema.TaggedError<CannotRead, { readonly brand: unique symbol }>()("CannotRead", {
  reason: Schema.String
}) {
  override get message(): string {
    return this.reason
  }
}

/** What someone hands to the site. */
export const Handed = Schema.Struct({
  file: Schema.instanceOf(File),
  /** They have it as a file of this name. Text that they paste is in none, and a picture of the site's own isn't on their disk. */
  isOnDisk: Schema.Boolean
})
export type Handed = typeof Handed.Type

/** What a file dialog offers, and a page takes when it is dropped. */
export const accepted = ["application/json", "image/png", ".json"]

/** The name of a file, without what says its format. */
export const nameOf = (file: string): string => String.replace(file, /(\.workflow)?\.(json|png)$/i, "")
