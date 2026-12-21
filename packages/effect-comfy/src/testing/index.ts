/**
 * A fake ComfyUI to test against, and the sample workflows and node
 * classes it serves; a dry run of an app's own code against given node
 * classes; and recordings of a ComfyUI's answers, replayed with none.
 *
 * @since 0.0.0
 */

/**
 * A fake ComfyUI on a real HTTP server.
 *
 * @since 0.0.0
 */
export * as FakeComfy from "./FakeComfy.ts"

/**
 * Sample workflows and node classes, the ones `FakeComfy` serves.
 *
 * @since 0.0.0
 */
export * as Samples from "./Samples.ts"

/**
 * Recordings of a `ComfyClient`'s calls and answers, and a client that
 * replays them with no ComfyUI.
 *
 * @since 0.0.4
 */
export * as Cassette from "./Cassette.ts"

/**
 * A `ComfyClient` that checks workflows as a ComfyUI with given node classes
 * would, and runs them to made-up outputs, with no server or GPU.
 *
 * @since 0.0.4
 */
export * as DryRun from "./DryRun.ts"
