import { Graph } from "../../../src/graph/index.ts"
import * as Nodes from "../nodes.ts"

const [photo] = Nodes.LoadImage({ image: "cat.png" }, "Photo")
// Not checked: the workflow leaves out "sharpen", which ImageScaleBy would send as false.
const upscale = Graph.unchecked("ImageScaleBy", { image: photo, upscale_method: "area", scale_by: 2 }, "Upscale")
const big = Nodes.SaveImage({ images: upscale.output(0), filename_prefix: "big" }, "Big")
const small = Nodes.SaveImage({ images: photo, filename_prefix: "small" }, "Small")

/**
 * Written by `comfy to-ts` from a ComfyUI workflow. `workflow` is the workflow
 * these nodes make, in ComfyUI's API format, and `ids` the ids that the nodes
 * given have there, to find their results in a run's outputs.
 */
export const { workflow, ids } = Graph.compile({ big, small })
