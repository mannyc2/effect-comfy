import { Schema } from "effect"

/**
 * The painter cannot paint here: there is no WebGL2 or too little of it
 * (`unsupported`), the browser took the GPU away and did so again on another
 * try (`lost`), or the picture could not be written as a file (`encode`).
 */
export class PainterUnavailable extends Schema.TaggedError<PainterUnavailable, { readonly brand: unique symbol }>()(
  "PainterUnavailable",
  { reason: Schema.Literals(["unsupported", "lost", "encode"]), detail: Schema.String }
) {
  override get message(): string {
    return `The painter cannot paint: ${this.detail}`
  }
}
