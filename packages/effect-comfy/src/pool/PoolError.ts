/**
 * Self-describing tagged errors produced when routing across a pool of ComfyUI
 * backends.
 *
 * Every error carries only opaque `BackendId`s and structured reasons — never
 * backend URLs, hostnames, ports, or tokens — so it travels safely across both
 * in-process clients and remote RPC hosts.
 *
 * @since 0.0.3
 */
export * from "../internal/poolError.ts"
