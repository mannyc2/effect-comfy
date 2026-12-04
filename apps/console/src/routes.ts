/**
 * Typed route union for the Effect UI web console spike.
 *
 * @since 0.0.0
 */
import { Route } from "effect/ui"

/**
 * Console routes: `/` (live queue monitor), `/system` (GPU and runtime stats),
 * and `/*` (not found).
 *
 * @since 0.0.0
 * @category routes
 */
export const ConsoleRoute = Route.union({
  Home: Route.make("/"),
  System: Route.make("/system"),
  NotFound: Route.make("/*")
})
