/** What the pages of the reference ask for. The build writes each answer as a file. */
import { Effect, Schema } from "effect"
import { Query } from "effect/ui"
import { PageMissing, reader } from "../data/Pages.ts"
import { CommandsData, ErrorsData, Glossary, Index, LayersData, Listing, ModulePage } from "./Data.ts"

const fixed = { error: PageMissing, staleTime: "Infinity" } as const

export class GetIndex extends Query.Service<GetIndex>()("docs/reference/GetIndex", { success: Index, ...fixed }) {
  static readonly layer = this.toLayer(Effect.map(reader(Index), (read) => () => read("reference/index")))
}

export class GetModule extends Query.Service<GetModule>()("docs/reference/GetModule", {
  args: { entry: Schema.String, module: Schema.String },
  success: ModulePage,
  ...fixed
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      reader(ModulePage),
      (read) =>
        ({ entry, module }) =>
          read(`reference/${entry}/${module}`)
    )
  )
}

/** What there is to say of the names of one module, or of Effect's. */
export class GetKnown extends Query.Service<GetKnown>()("docs/reference/GetKnown", {
  args: { file: Schema.String },
  success: Glossary,
  ...fixed
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      reader(Glossary),
      (read) =>
        ({ file }) =>
          read(`reference/known/${file}`)
    )
  )
}

/** Every export with the names in its type. Only a browser asks for it, once someone looks for something. */
export class GetListing extends Query.Service<GetListing>()("docs/reference/GetListing", {
  success: Listing,
  ...fixed
}) {
  static readonly layer = this.toLayer(Effect.map(reader(Listing), (read) => () => read("reference/exports")))
}

export class GetErrors extends Query.Service<GetErrors>()("docs/reference/GetErrors", {
  success: ErrorsData,
  ...fixed
}) {
  static readonly layer = this.toLayer(Effect.map(reader(ErrorsData), (read) => () => read("reference/errors")))
}

export class GetCommands extends Query.Service<GetCommands>()("docs/reference/GetCommands", {
  success: CommandsData,
  ...fixed
}) {
  static readonly layer = this.toLayer(Effect.map(reader(CommandsData), (read) => () => read("reference/commands")))
}

export class GetLayers extends Query.Service<GetLayers>()("docs/reference/GetLayers", {
  success: LayersData,
  ...fixed
}) {
  static readonly layer = this.toLayer(Effect.map(reader(LayersData), (read) => () => read("reference/layers")))
}
