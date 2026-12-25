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
 * Writes a workflow as a module of `Graph` code over the node classes
 * `NodeCodegen` writes, for `comfy to-ts`.
 *
 * @since 0.0.4
 */
export * as GraphCodegen from "./GraphCodegen.ts"

/**
 * Writes a server's model names as a declaration file, for `comfy models`.
 *
 * @since 0.0.6
 */
export * as ModelCodegen from "./ModelCodegen.ts"

/**
 * Writes a server's node classes as a module of `Graph` nodes, for
 * `comfy codegen`.
 *
 * @since 0.0.0
 */
export * as NodeCodegen from "./NodeCodegen.ts"

/**
 * Writes the workflows saved in a server, with the inputs of each, as a
 * declaration file.
 *
 * @since 0.0.7
 */
export * as SavedWorkflowCodegen from "./SavedWorkflowCodegen.ts"

/**
 * The model names an editor suggests, which `comfy models` and the content
 * mapper of `effect-comfy-cli` add a server's to. Exported as it is, and not
 * under a name of its own, because a declaration file can add to an interface
 * only where a module exports it directly.
 *
 * @since 0.0.6
 */
export * from "./ModelNames.ts"
