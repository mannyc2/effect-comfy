/**
 * Unauthenticated operational HTTP routes (`/healthz` and `/readyz`) for
 * `MultiHost`.
 *
 * Intentionally emits only opaque aggregate counts — never backend URLs,
 * hostnames, ports, error bodies, or tokens. Uses `HttpStatus` and RFC 9457
 * `ProblemDetails` for unready responses, with `Cache-Control: no-store`.
 */
import { Array, Effect, Layer } from "effect"
import { HttpRouter, HttpServerResponse, HttpStatus, ProblemDetails } from "effect/http"
import type { ComfyBackends } from "../ComfyBackends.ts"
import { BackendHealth, type BackendSnapshot } from "../HostSchema.ts"

const noStoreHeaders = { "cache-control": "no-store" } as const

const isReadyBackend = (snapshot: BackendSnapshot): boolean =>
  !BackendHealth.guards.Draining(snapshot.health) &&
  !BackendHealth.guards.Unhealthy(snapshot.health) &&
  snapshot.circuit !== "Open"

/**
 * Mounts `GET /healthz` (process liveness) and `GET /readyz` (at least one
 * backend eligible to accept work, else 503 `application/problem+json`).
 */
export const layerHealthEndpoints = (
  backends: ComfyBackends["Service"]
): Layer.Layer<never, never, HttpRouter.HttpRouter> => {
  const healthz = HttpRouter.add(
    "GET",
    "/healthz",
    Effect.map(backends.snapshots, (snaps) =>
      HttpServerResponse.jsonUnsafe(
        { status: "ok", backends: snaps.length },
        { status: HttpStatus.fromLiteral("OK"), headers: noStoreHeaders }
      )
    )
  )

  const readyz = HttpRouter.add(
    "GET",
    "/readyz",
    Effect.map(backends.snapshots, (snaps) => {
      const total = snaps.length
      const ready = Array.filter(snaps, (snap) => isReadyBackend(snap)).length
      if (ready > 0) {
        return HttpServerResponse.jsonUnsafe(
          { status: "ready", ready, total },
          { status: HttpStatus.fromLiteral("OK"), headers: noStoreHeaders }
        )
      }
      return HttpServerResponse.setHeader(
        ProblemDetails.toResponse({
          type: ProblemDetails.blankType,
          status: HttpStatus.fromLiteral("ServiceUnavailable"),
          title: "Service Unavailable",
          detail: total === 0 ? "No ComfyUI backends are registered" : "No ComfyUI backend is currently ready",
          ready: 0,
          total
        }),
        "cache-control",
        "no-store"
      )
    })
  )

  return Layer.merge(healthz, readyz)
}
