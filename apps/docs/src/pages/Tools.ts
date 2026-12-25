/** The tools: pages to do something with ComfyUI's nodes and with workflows. Each loads with the first visit to it. */
import { Component } from "effect/ui"
import { DocsRoute } from "../routes.ts"

export const ToolNodes = Component.lazy("ToolNodes", () =>
  import("../tools/pages/NodesPage.ts").then((module) => module.Nodes)
)
export const ToolNode = Component.lazy("ToolNode", () =>
  import("../tools/pages/NodePage.ts").then((module) => module.Node)
)

/** The pages for the build to write, without those of the nodes. */
export const toolPaths: ReadonlyArray<string> = [DocsRoute.ToolNodes.href()]
