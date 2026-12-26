/**
 * What a `NodeSession`'s calls fail with, beside the errors any run has
 * (`ComfyError`).
 *
 * @since 0.0.7
 */
import { Match, Schema } from "effect"
import { PromptId } from "../ComfySchema.ts"

const addOn = "the effect-comfy-bridge add-on"

/**
 * This ComfyUI does not have the add-on a session needs, or did not load it:
 * its log then says why.
 *
 * @since 0.0.7
 * @category errors
 */
export class BridgeMissing extends Schema.TaggedError<BridgeMissing, { readonly brand: unique symbol }>()(
  "BridgeMissing",
  {}
) {
  /**
   * @since 0.0.7
   */
  override get message(): string {
    return `This ComfyUI does not have ${addOn}, which running single nodes needs. Put its folder in ComfyUI's custom_nodes folder and restart ComfyUI. If it is there, ComfyUI's log says why it did not load.`
  }
}

/**
 * The add-on this ComfyUI has and this library do not understand each other:
 * one of them is too old. `version` is the add-on's, `protocol` what it
 * speaks, and `needed` what this library does.
 *
 * @since 0.0.7
 * @category errors
 */
export class BridgeMismatch extends Schema.TaggedError<BridgeMismatch, { readonly brand: unique symbol }>()(
  "BridgeMismatch",
  { version: Schema.String, protocol: Schema.Finite, needed: Schema.Finite }
) {
  /**
   * @since 0.0.7
   */
  override get message(): string {
    const update =
      this.protocol < this.needed
        ? "Put a newer one in ComfyUI's custom_nodes folder and restart ComfyUI."
        : "Install a newer effect-comfy in this program."
    return `This ComfyUI has version ${this.version} of ${addOn}, which speaks protocol ${this.protocol}, and this effect-comfy speaks protocol ${this.needed}. ${update}`
  }
}

/**
 * The session is over, and ComfyUI let go of everything it held: ComfyUI
 * restarted, it did not hear from this program for as long as the session's
 * lease, or the scope or the layer that opened the session closed. The values
 * are gone, so go on from a new session.
 *
 * @since 0.0.7
 * @category errors
 */
export class SessionEnded extends Schema.TaggedError<SessionEnded, { readonly brand: unique symbol }>()(
  "SessionEnded",
  {}
) {
  /**
   * @since 0.0.7
   */
  override get message(): string {
    return "ComfyUI no longer has this session or its values: ComfyUI restarted, did not hear from this program for as long as the lease, or the scope or layer that opened the session closed"
  }
}

/**
 * A value was used that this session does not hold.
 *
 * - `Released`: it was released, or its node gave nothing for this output, as
 *   a switch does for the way not taken.
 * - `NotAsked`: its node was run for other outputs only, or for what it
 *   reports. Reading it would run the node again, which can cost money or give
 *   something that does not belong with what the first run gave. Ask for the
 *   node itself, which holds all its outputs, or for each output that is needed
 *   in the step that runs it.
 * - `OtherSession`: another session holds it.
 * - `OtherWorkflow`: it is an output of a node that `Graph.build` added to a
 *   workflow, not of a node made by calling its class.
 *
 * Nothing was run for a call that fails with it, unless the value went while
 * the step waited in the queue.
 *
 * @since 0.0.7
 * @category errors
 */
export class ValueNotHeld extends Schema.TaggedError<ValueNotHeld, { readonly brand: unique symbol }>()(
  "ValueNotHeld",
  { reason: Schema.Literals(["Released", "NotAsked", "OtherSession", "OtherWorkflow"]) }
) {
  /**
   * @since 0.0.7
   */
  override get message(): string {
    return Match.value(this.reason).pipe(
      Match.when("Released", () => "This value was released, or its node gave nothing for this output"),
      Match.when(
        "NotAsked",
        () =>
          "This output was not asked for when its node ran, so ComfyUI does not hold it. Ask for the node itself, which holds every output, or for this one in the same step as the others"
      ),
      Match.when("OtherSession", () => "This value is held by another session"),
      Match.when(
        "OtherWorkflow",
        () => "This output is of a node added with Graph.build: a session takes nodes made by calling their class"
      ),
      Match.exhaustive
    )
  }
}

/**
 * A node ran and gave something else than one plain value where its class says
 * `INT`, `FLOAT`, `STRING` or `BOOLEAN`: a list of several, nothing, a value
 * of another type, or an integer that a JavaScript number would round.
 *
 * The value is not lost. `hold` with the same nodes and this `promptId` gives
 * a reference to it without running the node again, and `inspect` says what
 * it is.
 *
 * @since 0.0.7
 * @category errors
 */
export class UnexpectedValue extends Schema.TaggedError<UnexpectedValue, { readonly brand: unique symbol }>()(
  "UnexpectedValue",
  { promptId: PromptId, output: Schema.String, expected: Schema.String, found: Schema.String }
) {
  /**
   * @since 0.0.7
   */
  override get message(): string {
    return `The output ${this.output} is ${this.found}, not one ${this.expected}. ComfyUI holds it: call hold with the same nodes and the prompt id ${this.promptId} for a reference to it`
  }
}

/**
 * A step was asked for a node that ComfyUI would not run: nothing reads an
 * output of it, and ComfyUI runs such a node only when its class saves or shows
 * something. It would leave the node out without an error. Nothing was run.
 *
 * It happens to a node that `Graph.unchecked` made, which says nothing of its
 * outputs. Ask for one of them, with its `output`.
 *
 * @since 0.0.7
 * @category errors
 */
export class NotAnOutputNode extends Schema.TaggedError<NotAnOutputNode, { readonly brand: unique symbol }>()(
  "NotAnOutputNode",
  { classType: Schema.String }
) {
  /**
   * @since 0.0.7
   */
  override get message(): string {
    return `ComfyUI runs a ${this.classType} only for a node that reads it, and nothing in this step does. Ask run or hold for one of its outputs`
  }
}

/**
 * This prompt id was used before, for a prompt whose results this session does
 * not hold: a step that was interrupted or that ComfyUI refused, or a prompt
 * from outside this session. A step runs once at most, so running it needs an
 * id that is new. Nothing was run.
 *
 * @since 0.0.7
 * @category errors
 */
export class PromptIdUsed extends Schema.TaggedError<PromptIdUsed, { readonly brand: unique symbol }>()(
  "PromptIdUsed",
  { promptId: PromptId }
) {
  /**
   * @since 0.0.7
   */
  override get message(): string {
    return `The prompt id ${this.promptId} was used before, for a prompt whose results this session does not hold. Use a new one to run the step`
  }
}

/**
 * The value holds no picture, or not that many, or the file given is not a
 * picture the add-on reads: a PNG, JPEG or WebP. `reason` says which.
 *
 * @since 0.0.7
 * @category errors
 */
export class NotAPicture extends Schema.TaggedError<NotAPicture, { readonly brand: unique symbol }>()("NotAPicture", {
  reason: Schema.String
}) {
  /**
   * @since 0.0.7
   */
  override get message(): string {
    return this.reason
  }
}
