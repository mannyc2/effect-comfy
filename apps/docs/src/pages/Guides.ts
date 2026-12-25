/** The guides. Their code comes with the first visit to one, since it can run programs. */
import { Array } from "effect"
import { Component } from "effect/ui"
import { ids } from "../guides/ids.ts"
import { DocsRoute } from "../routes.ts"

export const Guides = Component.lazy("Guides", () =>
  import("../guides/pages/IndexPage.ts").then((module) => module.Guides)
)
export const Guide = Component.lazy("Guide", () =>
  import("../guides/pages/GuidePage.ts").then((module) => module.Guide)
)

/** The pages for the build to write. */
export const guidePaths: ReadonlyArray<string> = [
  DocsRoute.Guides.href(),
  ...Array.map(ids, (id) => DocsRoute.Guide.href({ params: { id } }))
]
