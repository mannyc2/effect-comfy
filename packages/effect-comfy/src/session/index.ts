/**
 * Runs ComfyUI's nodes one at a time from a program, with their results kept
 * in ComfyUI. ComfyUI needs the `effect-comfy-bridge` add-on for it.
 *
 * @since 0.0.6
 */

/**
 * A session with one ComfyUI: runs a node, or several as one step, and gives
 * back numbers and texts, and references to everything else.
 *
 * @since 0.0.6
 */
export * as NodeSession from "./NodeSession.ts"

/**
 * What a session's calls fail with, beside the errors of any run.
 *
 * @since 0.0.6
 */
export * as SessionError from "./SessionError.ts"

/**
 * What a value ComfyUI holds is: its type, shape and range, and whether it
 * has NaN.
 *
 * @since 0.0.6
 */
export * as ValueInfo from "./ValueInfo.ts"
