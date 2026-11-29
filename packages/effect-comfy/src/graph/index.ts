/**
 * Workflows written as code: a typed builder over the node classes
 * `comfy codegen` writes.
 *
 * @since 0.0.0
 */

/**
 * A typed builder for API-format workflows, over node classes that
 * `NodeCodegen` generates.
 *
 * @since 0.0.0
 */
export * as Graph from "./Graph.ts"

/**
 * Writes a server's node classes as a module of `Graph` nodes, for
 * `comfy codegen`.
 *
 * @since 0.0.0
 */
export * as NodeCodegen from "./NodeCodegen.ts"
