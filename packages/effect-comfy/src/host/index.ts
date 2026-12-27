/**
 * Multi-backend HTTP/WebSocket RPC host and cluster control plane layered over
 * `effect-comfy/pool`: the gateway (`MultiHost`), cluster telemetry/admin
 * contracts (`ClusterRpcs`, `HostSchema`), Effect metrics & Prometheus
 * `/metrics` (`HostObservability`), and the client that manages a pool, in this
 * process or behind a `MultiHost` (`ClusterControl`).
 *
 * For in-process multi-GPU pooling without running an HTTP/WS server, import
 * directly from `effect-comfy/pool`.
 *
 * @since 0.0.3
 */

/**
 * @since 0.0.13
 */
export * as ClusterControl from "./ClusterControl.ts"

/**
 * @since 0.0.3
 */
export * as ClusterRpcs from "./ClusterRpcs.ts"

/**
 * @since 0.0.3
 */
export * as HostObservability from "./HostObservability.ts"

/**
 * @since 0.0.3
 */
export * as HostSchema from "./HostSchema.ts"

/**
 * @since 0.0.3
 */
export * as MultiHost from "./MultiHost.ts"
