/**
 * The errors of `effect-comfy/eval`.
 *
 * @since 0.0.5
 */
import { Array, Record, Schema } from "effect"

/**
 * What an eval keeps could not be read or written: a store that failed, a
 * picture that is gone or cut short, or a value that does not fit its schema.
 * It says nothing about the version being tried, so `Eval.run` ends with it
 * rather than count it as that version's failure.
 *
 * @since 0.0.5
 * @category errors
 */
export class StoreError extends Schema.TaggedError<StoreError, { readonly brand: unique symbol }>()("StoreError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect())
}) {}

/**
 * `ComfyEval.image` was asked for the one image of a render, or of one of its
 * nodes, and there was none or more than one. `nodes` says how many each node
 * gave.
 *
 * @since 0.0.5
 * @category errors
 */
export class NotOneImage extends Schema.TaggedError<NotOneImage, { readonly brand: unique symbol }>()("NotOneImage", {
  nodeId: Schema.optional(Schema.String),
  nodes: Schema.Record(Schema.String, Schema.Int)
}) {
  /**
   * @since 0.0.5
   */
  override get message(): string {
    const asked = this.nodeId === undefined ? "the render" : `node ${this.nodeId}`
    const given = Record.toEntries(this.nodes)
    const counts = Array.join(
      Array.map(given, ([nodeId, count]) => `node ${nodeId} gave ${count}`),
      ", "
    )
    return `Expected one image from ${asked}: ${Array.isReadonlyArrayNonEmpty(given) ? counts : "no node gave any"}`
  }
}
