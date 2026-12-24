import { assert, describe, it, layer } from "@effect/vitest"
import { Array, Context, Effect, Layer } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { Socket } from "effect/socket"
import { ComfyClient, ComfySchema } from "../../src/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"

const { FromOld, SetValue } = ComfySchema.InputMapping.cases

layer(FakeComfy.layerClient)("GetFeatures and GetNodeReplacements", (test) => {
  test.effect("read ComfyUI's flags, all of them, and its replacements for its own nodes", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      assert.deepStrictEqual(yield* comfy("GetFeatures", undefined), FakeComfy.serverFeatures)
      assert.deepStrictEqual(yield* comfy("GetNodeReplacements", undefined), {
        ResizeImagesByLongerEdge: [
          {
            newClass: "ImageScaleToMaxDimension",
            oldWidgets: ["longer_edge"],
            inputs: [
              FromOld.make({ input: "image", oldInput: "images" }),
              FromOld.make({ input: "largest_size", oldInput: "longer_edge" }),
              SetValue.make({ input: "upscale_method", value: "lanczos" })
            ],
            outputs: [{ oldIndex: 0, newIndex: 0 }]
          }
        ],
        ImageBatch: [
          {
            newClass: "BatchImagesNode",
            oldWidgets: [],
            inputs: [
              FromOld.make({ input: "images.image0", oldInput: "image1" }),
              FromOld.make({ input: "images.image1", oldInput: "image2" })
            ],
            outputs: []
          }
        ],
        T2IAdapterLoader: [
          {
            newClass: "ControlNetLoader",
            oldWidgets: [],
            inputs: [FromOld.make({ input: "control_net_name", oldInput: "t2i_adapter_name" })],
            outputs: []
          }
        ],
        Load3DAnimation: [{ newClass: "Load3D", oldWidgets: [], inputs: [], outputs: [] }]
      })
    })
  )
})

// Flags a custom node or a newer ComfyUI sends, of other types than the ones
// this client reads; and replacements a custom node wrote by hand.
const Odd = FakeComfy.layerClientWith({
  features: {
    max_upload_size: "100MB",
    node_replacements: "yes",
    assets: "yes",
    supports_preview_metadata: true,
    custom: [1]
  },
  nodeReplacements: {
    OldSampler: [
      {
        new_node_id: "NewSampler",
        old_widget_ids: ["seed", 7],
        input_mapping: [
          { new_id: "model", old_id: "model" },
          { new_id: "steps" },
          { new_id: "cfg", old_id: 8 },
          { new_id: "denoise", set_value: null },
          "junk"
        ],
        output_mapping: [
          { new_idx: "0", old_idx: 0 },
          { new_idx: 1, old_idx: 2 }
        ]
      },
      { old_node_id: "OldSampler", new_node_id: 3 }
    ],
    Unreadable: [{ new_node_id: null }],
    NotAList: { new_node_id: "Other" }
  }
})

layer(Odd)("GetFeatures and GetNodeReplacements of a ComfyUI with custom nodes", (test) => {
  test.effect("leave out what they cannot read, and keep the rest", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      assert.deepStrictEqual(yield* comfy("GetFeatures", undefined), { supports_preview_metadata: true, custom: [1] })
      assert.deepStrictEqual(yield* comfy("GetNodeReplacements", undefined), {
        OldSampler: [
          {
            newClass: "NewSampler",
            oldWidgets: [],
            inputs: [
              FromOld.make({ input: "model", oldInput: "model" }),
              SetValue.make({ input: "denoise", value: null })
            ],
            outputs: [{ oldIndex: 2, newIndex: 1 }]
          }
        ]
      })
    })
  )
})

describe("GetNodeReplacements of a ComfyUI without the route", () => {
  it.effect("is empty, where GetFeatures fails with ComfyUI's 404", () =>
    Effect.gen(function* () {
      // An older ComfyUI has neither route.
      const server = HttpClient.make((request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, new Response("404: Not Found", { status: 404 })))
      )
      const context = yield* Layer.build(
        ComfyClient.layer({ baseUrl: new URL("http://comfy.test") }).pipe(
          Layer.provide(Layer.succeed(HttpClient.HttpClient, server)),
          Layer.provide(Socket.layerWebSocketConstructorGlobal)
        )
      )
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      assert.deepStrictEqual(yield* comfy("GetNodeReplacements", undefined), {})
      assert.strictEqual((yield* Effect.flip(comfy("GetFeatures", undefined))).status, 404)
    }).pipe(Effect.scoped)
  )
})

describe("ListJobs of a job whose preview a custom node wrote", () => {
  it.effect("leaves out the fields of another type, and keeps the rest", () =>
    Effect.gen(function* () {
      const id = "00000000-0000-4000-8000-000000000001"
      const preview = { id: "not-a-uuid", filename: "a.png", subfolder: 3, type: "output", rating: 5 }
      const server = HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json({
              jobs: [{ id, status: "completed", preview_output: preview }],
              pagination: { offset: 0, limit: 1, total: 1, has_more: false }
            })
          )
        )
      )
      const context = yield* Layer.build(
        ComfyClient.layer({ baseUrl: new URL("http://comfy.test") }).pipe(
          Layer.provide(Layer.succeed(HttpClient.HttpClient, server)),
          Layer.provide(Socket.layerWebSocketConstructorGlobal)
        )
      )
      const { jobs } = yield* Context.get(context, ComfyClient.ComfyClient)("ListJobs", {})
      assert.deepStrictEqual(
        Array.map(jobs, (job) => job.previewOutput),
        [{ filename: "a.png", type: "output", rating: 5 }]
      )
    }).pipe(Effect.scoped)
  )
})
