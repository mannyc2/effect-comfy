/**
 * The fake ComfyUI the examples' tests run against, from
 * `effect-comfy/testing`, on Node's HTTP server at a free port.
 */
import { NodeHttpServer } from "@effect/platform-node"
import { Layer } from "effect"
import { FakeComfy } from "effect-comfy/testing"

export { FakeComfy, Samples } from "effect-comfy/testing"

/** The fake ComfyUI, with a `ComfyConnection` to it. */
export const FakeComfyLive = FakeComfy.layer.pipe(Layer.provideMerge(NodeHttpServer.layerTest))
