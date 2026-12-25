/** What the pages about nodes ask for. A class is a file of its own, as most people look at a few. */
import { Effect, Schema } from "effect"
import { Command, Query } from "effect/ui"
import { PageMissing, reader } from "../../data/Pages.ts"
import { Flows, NodeCard, NodeIndex } from "./Data.ts"

const fixed = { error: PageMissing, staleTime: "Infinity" } as const

export class GetNode extends Query.Service<GetNode>()("docs/tools/GetNode", {
  args: { name: Schema.String },
  success: NodeCard,
  ...fixed
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      reader(NodeCard),
      (read) =>
        ({ name }) =>
          read(`nodes/${name}`)
    )
  )
}

export class GetNodes extends Query.Service<GetNodes>()("docs/tools/GetNodes", { success: NodeIndex, ...fixed }) {
  static readonly layer = this.toLayer(Effect.map(reader(NodeIndex), (read) => () => read("nodes/index")))
}

export class GetFlows extends Query.Service<GetFlows>()("docs/tools/GetFlows", { success: Flows, ...fixed }) {
  static readonly layer = this.toLayer(Effect.map(reader(Flows), (read) => () => read("nodes/flows")))
}

/** Gets a class that someone is about to go to. */
export class Fetch extends Command.Service<Fetch>()("docs/tools/FetchNode", { args: { name: Schema.String } }) {
  static readonly layer = this.toLayer(
    Effect.map(
      Effect.context<GetNode>(),
      (nodes) =>
        ({ name }) =>
          GetNode.prefetch({ name }).pipe(Effect.provide(nodes))
    )
  )
}
