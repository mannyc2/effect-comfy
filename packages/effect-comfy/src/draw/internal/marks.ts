/**
 * What a look draws around a node: a badge over it, and what shows that it
 * failed.
 */
import * as Geometry from "@effect-diagram/scene/Geometry"
import { Option } from "effect"
import type { Placed } from "./look.ts"
import type { Box } from "../WorkflowView.ts"

/** A placed node with its badge, and with room for what shows `failure` far around it that it failed. */
export const withMarks = (
  placed: Omit<Placed, "badge" | "reach">,
  { badge, failure }: { readonly badge: Option.Option<Box>; readonly failure: number }
): Placed => ({
  ...placed,
  badge,
  reach:
    Geometry.union([
      Geometry.inflate(placed.box, placed.node.failed ? failure : 0),
      ...Option.match(badge, { onNone: () => [], onSome: (box) => [box] })
    ]) ?? placed.box
})
