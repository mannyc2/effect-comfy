import { Schema } from "effect"
import { Route } from "effect/ui"
import { Make } from "./data/Tasks.ts"

/** What the canvas with all recipes is ordered by. */
export const By = Schema.Literals(["time", "likeness", "date"])

/** What the reference's index is asked for: a name, a kind, a version, or the names in a type. */
const reference = {
  find: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.String),
  since: Schema.optional(Schema.String),
  takes: Schema.optional(Schema.String),
  gives: Schema.optional(Schema.String),
  fails: Schema.optional(Schema.String),
  needs: Schema.optional(Schema.String)
}
export type ReferenceSearch = Schema.Struct<typeof reference>["Type"]

export const DocsRoute = Route.union({
  Home: Route.make("/"),
  Workflows: Route.make("/workflows", {
    search: {
      make: Schema.optional(Make),
      /** The longest you want to wait, in seconds. */
      in: Schema.optional(Schema.Finite),
      by: Schema.optional(By),
      find: Schema.optional(Schema.String)
    }
  }),
  /** A workflow that you opened, by what it is called in your browser, or the place to open one. */
  Yours: Route.make("/workflows/yours", { search: { file: Schema.optional(Schema.String) } }),
  Recipe: Route.make("/workflows/:id", { params: { id: Schema.String } }),
  Guides: Route.make("/guides"),
  Guide: Route.make("/guides/:id", { params: { id: Schema.String } }),
  Reference: Route.make("/reference", { search: reference }),
  Errors: Route.make("/reference/errors"),
  Commands: Route.make("/reference/commands"),
  Layers: Route.make("/reference/layers", {
    search: {
      /** The service, or the layer, that someone needs. */
      for: Schema.optional(Schema.String),
      /** What the program runs on. */
      on: Schema.optional(Schema.String),
      /** The layers chosen where there are several, with commas between them. */
      with: Schema.optional(Schema.String)
    }
  }),
  Module: Route.make("/reference/:entry/:module", { params: { entry: Schema.String, module: Schema.String } }),
  Tools: Route.make("/tools"),
  /** ComfyUI's nodes: by their names, by what they take and give, and by what gets from one thing to another. */
  ToolNodes: Route.make("/tools/nodes", {
    search: {
      find: Schema.optional(Schema.String),
      /** The type that someone has, and the one that they want. */
      have: Schema.optional(Schema.String),
      want: Schema.optional(Schema.String)
    }
  }),
  /** One of them, with the way that someone came along. */
  ToolNode: Route.make("/tools/nodes/:name", {
    params: { name: Schema.String },
    search: { chain: Schema.optional(Schema.String), at: Schema.optional(Schema.Finite) }
  }),
  /** Two workflows: recipes, or files that you opened. */
  Compare: Route.make("/tools/compare", {
    search: {
      a: Schema.optional(Schema.String),
      b: Schema.optional(Schema.String),
      /** One of them alone on the canvas. Without it, both are there. */
      show: Schema.optional(Schema.Literals(["a", "b"])),
      /** The difference that someone looks at, by its place in the graph. */
      at: Schema.optional(Schema.String)
    }
  }),
  Picture: Route.make("/tools/picture", { search: { of: Schema.optional(Schema.String) } }),
  /** The parts of the site at work. */
  Design: Route.make("/design"),
  NotFound: Route.make("/*")
})
export type DocsRoute = typeof DocsRoute.Type

/** The route of the canvas with all recipes: what you look at is in its address. */
export const WorkflowsRoute = DocsRoute.subset(["Workflows"])

/** The route of the reference's index: so is what you look for. */
export const ReferenceRoute = DocsRoute.subset(["Reference"])

export const ToolNodesRoute = DocsRoute.subset(["ToolNodes"])
export const ToolNodeRoute = DocsRoute.subset(["ToolNode"])
export const CompareRoute = DocsRoute.subset(["Compare"])
export const PictureRoute = DocsRoute.subset(["Picture"])

/** The route of the page that puts layers together: so is what they are for. */
export const LayersRoute = DocsRoute.subset(["Layers"])
