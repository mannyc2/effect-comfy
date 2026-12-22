/**
 * In-process multi-GPU / multi-backend pooling for `effect-comfy` with no
 * HTTP server or WebSocket proxy required: isolated backend pools and health
 * monitors (`ComfyBackends`), pluggable routing strategies (`ComfyRouter`),
 * the model tiers affinity keys are made of (`PoolAffinity`), at-most-once
 * prompt ownership (`PromptDirectory`), per-call routing headers and
 * middleware (`PoolRouting`), lifecycle hooks (`PoolHooks`), backends that
 * join once ready and leave once idle (`PoolLifecycle`), and in-process
 * handlers + clients (`ComfyPool`).
 *
 * To expose a pool over HTTP/WebSocket with cluster control-plane RPCs and
 * Prometheus `/metrics`, layer `effect-comfy/host` on top.
 *
 * @since 0.0.3
 */

/**
 * @since 0.0.3
 */
export * as ComfyBackends from "./ComfyBackends.ts"

/**
 * @since 0.0.3
 */
export * as ComfyPool from "./ComfyPool.ts"

/**
 * @since 0.0.3
 */
export * as ComfyRouter from "./ComfyRouter.ts"

/**
 * @since 0.0.4
 */
export * as PoolAffinity from "./PoolAffinity.ts"

/**
 * @since 0.0.3
 */
export * as PoolError from "./PoolError.ts"

/**
 * @since 0.0.3
 */
export * as PoolHooks from "./PoolHooks.ts"

/**
 * Backends that join the pool once ready and warm, and leave once idle.
 *
 * @since 0.0.4
 */
export * as PoolLifecycle from "./PoolLifecycle.ts"

/**
 * @since 0.0.3
 */
export * as PoolRouting from "./PoolRouting.ts"

/**
 * @since 0.0.3
 */
export * as PoolSchema from "./PoolSchema.ts"

/**
 * @since 0.0.3
 */
export * as PromptDirectory from "./PromptDirectory.ts"
