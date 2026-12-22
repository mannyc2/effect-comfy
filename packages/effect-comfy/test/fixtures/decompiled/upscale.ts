import { Graph } from "../../../src/graph/index.ts"
import * as Nodes from "../nodes.ts"

/**
 * Written by `comfy to-ts` from a ComfyUI workflow. `workflow` is the workflow
 * this builds, in ComfyUI's API format, and `outputs` its output nodes, whose
 * ids `Graph.nodeId` gives.
 */
export const { workflow, result: outputs } = Graph.buildWith((graph) => {
  const photo = graph.add(Nodes.LoadImage, { image: "cat.png" }, { title: "Photo" })
  // Not checked: the workflow leaves out "sharpen", which graph.add would send as false.
  const upscale = graph.node(
    "ImageScaleBy",
    { image: photo.IMAGE, upscale_method: "area", scale_by: 2 },
    { title: "Upscale" }
  )
  const big = graph.add(Nodes.SaveImage, { images: upscale.output(0), filename_prefix: "big" }, { title: "Big" })
  const small = graph.add(Nodes.SaveImage, { images: photo.IMAGE, filename_prefix: "small" }, { title: "Small" })
  return { big, small }
})
