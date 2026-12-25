/** The tools: pages to do something with ComfyUI's nodes and with workflows. Each loads with the first visit to it. */
import { Component } from "effect/ui"
import { DocsRoute } from "../routes.ts"

export const Tools = Component.lazy("Tools", () => import("../tools/pages/IndexPage.ts").then((module) => module.Tools))
export const ToolNodes = Component.lazy("ToolNodes", () =>
  import("../tools/pages/NodesPage.ts").then((module) => module.Nodes)
)
export const ToolNode = Component.lazy("ToolNode", () =>
  import("../tools/pages/NodePage.ts").then((module) => module.Node)
)
export const Compare = Component.lazy("Compare", () =>
  import("../tools/pages/ComparePage.ts").then((module) => module.Compare)
)
export const Picture = Component.lazy("Picture", () =>
  import("../tools/pages/PicturePage.ts").then((module) => module.Picture)
)

/** The pages for the build to write, without those of the nodes. */
export const toolPaths: ReadonlyArray<string> = [
  DocsRoute.Tools.href(),
  DocsRoute.ToolNodes.href(),
  DocsRoute.Compare.href(),
  DocsRoute.Picture.href()
]
