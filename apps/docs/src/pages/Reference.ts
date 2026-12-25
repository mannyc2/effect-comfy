/** The pages of the reference. Each loads with the first visit to it, and so does what only it needs. */
import { Array } from "effect"
import { Component } from "effect/ui"
import type { Index } from "../reference/Data.ts"
import { DocsRoute } from "../routes.ts"

export const Reference = Component.lazy("Reference", () =>
  import("../reference/pages/IndexPage.ts").then((module) => module.Reference)
)
export const Module = Component.lazy("Module", () =>
  import("../reference/pages/ModulePage.ts").then((module) => module.Module)
)
export const Errors = Component.lazy("Errors", () =>
  import("../reference/pages/ErrorsPage.ts").then((module) => module.Errors)
)
export const Commands = Component.lazy("Commands", () =>
  import("../reference/pages/CommandsPage.ts").then((module) => module.Commands)
)
export const Layers = Component.lazy("Layers", () =>
  import("../reference/pages/LayersPage.ts").then((module) => module.Layers)
)

/** What a name is, beside every link to it. */
export const NamePeek = Component.lazy("NamePeek", () =>
  import("../reference/peek/NamePeek.ts").then((module) => module.NamePeek)
)

/** The pages for the build to write. */
export const referencePaths = ({ entries }: Index): ReadonlyArray<string> => [
  DocsRoute.Reference.href(),
  DocsRoute.Errors.href(),
  DocsRoute.Commands.href(),
  DocsRoute.Layers.href(),
  ...Array.flatMap(entries, ({ id, modules }) =>
    Array.map(modules, ({ name }) => DocsRoute.Module.href({ params: { entry: id, module: name } }))
  )
]
