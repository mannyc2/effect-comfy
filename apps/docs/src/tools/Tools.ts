/** The way from one tool to the other, at the top of both. */
import { Array } from "effect"
import type { Html } from "effect/ui/html"
import { DocsRoute } from "../routes.ts"

const tools = [
  { name: "nodes", title: "Find a node", href: () => DocsRoute.ToolNodes.href() },
  { name: "picture", title: "Draw a workflow", href: () => DocsRoute.Picture.href() }
]

export const Tools = <M>(h: Html.H<M>, here: "nodes" | "picture") =>
  h.nav
    .class("tools-ways")
    .attr("aria-label", "Tools")
    .children(
      Array.map(tools, ({ href, name, title }) =>
        h.a
          .key(name)
          .attrs({ href: href(), "aria-current": name === here ? "page" : undefined })
          .children(title)
      )
    )
