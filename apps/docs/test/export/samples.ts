/** What the tests of the export draw. */
import { NodeServices } from "@effect/platform-node"
import { Array, Layer, Option, Schema } from "effect"
import { Fonts } from "effect-comfy/draw"
import { Samples } from "effect-comfy/testing"
import { NodeSpec } from "effect-comfy/workflow"
import { layer as drawingLayer } from "../../src/export/draw.ts"

export const specs = NodeSpec.fromObjectInfo(
  Option.getOrThrow(Schema.decodeUnknownOption(NodeSpec.ObjectInfo)(Samples.objectInfo))
)

export const fonts = Fonts.layer.pipe(Layer.provide(NodeServices.layer))

/** What answers for the worker, in memory. */
export const handlers = drawingLayer.pipe(Layer.provide(fonts))

const { nodes } = Option.getOrThrow(
  Schema.decodeUnknownOption(Schema.Struct({ nodes: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)) }))(
    Samples.txt2imgEditor
  )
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

/** The start of a PNG, which has all that is read of one. */
export const pictureOf = (width: number, height: number) =>
  Samples.png(
    Samples.pngChunk(
      "IHDR",
      Uint8Array.from([0, 0, width >> 8, width & 255, 0, 0, height >> 8, height & 255, 8, 2, 0, 0, 0])
    )
  )
