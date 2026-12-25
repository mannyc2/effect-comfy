/** What the pages ask for. The build writes each answer as a file, which changes only when the site does. */
import { Effect, Schema } from "effect"
import { Query } from "effect/ui"
import { Collection } from "./Collection.ts"
import { Kinds } from "./Kinds.ts"
import { PageMissing, reader } from "./Pages.ts"
import { RecipePage } from "./RecipePage.ts"
import { Samples } from "./Samples.ts"
import { Record as LineRecord } from "../lab/line/Record.ts"
import { Record as PoolRecord } from "../lab/pool/Record.ts"
import { Wiring } from "../lab/links/Wiring.ts"
import { Drawn as AgentDrawn } from "../lab/agent/Drawn.ts"
import { Drawn as CutsDrawn } from "../lab/cuts/Drawn.ts"
import { Drawn as PosterDrawn } from "../lab/poster/Drawn.ts"
import { Entries, Guide } from "../guides/Guide.ts"
import { Program } from "../program/Output.ts"

const fixed = { error: PageMissing, staleTime: "Infinity" } as const

export class GetCollection extends Query.Service<GetCollection>()("docs/GetCollection", {
  success: Collection,
  ...fixed
}) {
  static readonly layer = this.toLayer(Effect.map(reader(Collection), (read) => () => read("collection")))
}

export class GetRecipe extends Query.Service<GetRecipe>()("docs/GetRecipe", {
  args: { id: Schema.String },
  success: RecipePage,
  ...fixed
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      reader(RecipePage),
      (read) =>
        ({ id }) =>
          read(`recipes/${id}`)
    )
  )
}

export class GetKinds extends Query.Service<GetKinds>()("docs/GetKinds", { success: Kinds, ...fixed }) {
  static readonly layer = this.toLayer(Effect.map(reader(Kinds), (read) => () => read("kinds")))
}

export class GetSamples extends Query.Service<GetSamples>()("docs/GetSamples", { success: Samples, ...fixed }) {
  static readonly layer = this.toLayer(Effect.map(reader(Samples), (read) => () => read("samples")))
}

export class GetProgram extends Query.Service<GetProgram>()("docs/GetProgram", {
  args: { id: Schema.String },
  success: Program,
  ...fixed
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      reader(Program),
      (read) =>
        ({ id }) =>
          read(`programs/${id}`)
    )
  )
}

export class GetLine extends Query.Service<GetLine>()("docs/GetLine", { success: LineRecord, ...fixed }) {
  static readonly layer = this.toLayer(Effect.map(reader(LineRecord), (read) => () => read("labs/line")))
}

export class GetLinks extends Query.Service<GetLinks>()("docs/GetLinks", { success: Wiring, ...fixed }) {
  static readonly layer = this.toLayer(Effect.map(reader(Wiring), (read) => () => read("labs/links")))
}

export class GetAgent extends Query.Service<GetAgent>()("docs/GetAgent", { success: AgentDrawn, ...fixed }) {
  static readonly layer = this.toLayer(Effect.map(reader(AgentDrawn), (read) => () => read("labs/agent")))
}

export class GetCuts extends Query.Service<GetCuts>()("docs/GetCuts", { success: CutsDrawn, ...fixed }) {
  static readonly layer = this.toLayer(Effect.map(reader(CutsDrawn), (read) => () => read("labs/cuts")))
}

export class GetPoster extends Query.Service<GetPoster>()("docs/GetPoster", { success: PosterDrawn, ...fixed }) {
  static readonly layer = this.toLayer(Effect.map(reader(PosterDrawn), (read) => () => read("labs/poster")))
}

export class GetPool extends Query.Service<GetPool>()("docs/GetPool", { success: PoolRecord, ...fixed }) {
  static readonly layer = this.toLayer(Effect.map(reader(PoolRecord), (read) => () => read("labs/pool")))
}

export class GetGuides extends Query.Service<GetGuides>()("docs/GetGuides", { success: Entries, ...fixed }) {
  static readonly layer = this.toLayer(Effect.map(reader(Entries), (read) => () => read("guides")))
}

export class GetGuide extends Query.Service<GetGuide>()("docs/GetGuide", {
  args: { id: Schema.String },
  success: Guide,
  ...fixed
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      reader(Guide),
      (read) =>
        ({ id }) =>
          read(`guides/${id}`)
    )
  )
}
