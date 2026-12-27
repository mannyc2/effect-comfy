/** What the tests of the export draw. */
import { NodeServices } from "@effect/platform-node"
import { Array, Effect, Layer, Option, Schema } from "effect"
import { Fonts } from "effect-comfy/draw"
import { Samples } from "effect-comfy/testing"
import { NodeSpec } from "effect-comfy/workflow"
import { layer as drawingLayer } from "../../src/export/draw.ts"

export const specs = NodeSpec.fromObjectInfo(
  Option.getOrThrow(Schema.decodeUnknownOption(NodeSpec.ObjectInfo)(Samples.objectInfo))
)

/**
 * Read before the tests start. The test host waits for a command, but not for a
 * file that the command needs, so on a busy machine the panel had no answer yet.
 */
export const fonts = Layer.succeedContext(
  await Effect.runPromise(Effect.scoped(Layer.build(Fonts.layer.pipe(Layer.provide(NodeServices.layer)))))
)

/** What answers for the worker, in memory. */
export const handlers = drawingLayer.pipe(Layer.provide(fonts))

const Graph = Schema.StructWithRest(
  Schema.Struct({ nodes: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)) }),
  [Schema.Record(Schema.String, Schema.Unknown)]
)
const graphOf = (saved: unknown) => Option.getOrThrow(Schema.decodeUnknownOption(Graph)(saved))
const { nodes } = graphOf(Samples.txt2imgEditor)
const { subgraphs } = Option.getOrThrow(
  Schema.decodeUnknownOption(Schema.Struct({ subgraphs: Schema.Array(Graph) }))(Samples.subgraphEditor.definitions)
)

/** The sample with its prompts in a group and a note beside it. */
export const editor = {
  ...Samples.txt2imgEditor,
  nodes: [
    ...Array.map(nodes, (node, index) => ({ pos: [400 * index, 0], size: [300, 120], ...node })),
    { id: 20, type: "Note", pos: [0, 600], size: [200, 100], mode: 0, widgets_values: ["Read me first"] }
  ],
  groups: [{ title: "Prompts", bounding: [1190, -60, 720, 200] }]
}

/** One subgraph, which has a note in it, beside a node and a group that have the name of the subgraph's node. */
export const nested = {
  ...Samples.subgraphEditor,
  nodes: [
    ...graphOf(Samples.subgraphEditor).nodes,
    { id: 30, type: "Note", title: "Scale", pos: [0, 900], size: [200, 100], widgets_values: ["Kept to myself"] },
    { id: 31, type: "Note", pos: [2000, 940], size: [200, 100], widgets_values: ["In the group"] }
  ],
  groups: [{ title: "Scale", bounding: [1950, 850, 400, 300] }],
  definitions: {
    subgraphs: Array.map(subgraphs, (subgraph) => ({
      ...subgraph,
      nodes: [
        ...subgraph.nodes,
        { id: 40, type: "Note", pos: [0, 400], size: [200, 100], widgets_values: ["Inside it"] }
      ]
    }))
  }
}

/** The start of a PNG, which has all that is read of one. */
export const pictureOf = (width: number, height: number) =>
  Samples.png(
    Samples.pngChunk(
      "IHDR",
      Uint8Array.from([0, 0, width >> 8, width & 255, 0, 0, height >> 8, height & 255, 8, 2, 0, 0, 0])
    )
  )
