/** Workflows for a dry run, and what it does with each. */
import { Array, Effect, Layer, Option, Record, Schema, Stream } from "effect"
import { ComfyClient, ComfySchema } from "../../../src/index.ts"
import { DryRun, Samples } from "../../../src/testing/index.ts"
import { type ApiWorkflow, NodeSpec } from "../../../src/workflow/index.ts"

export const decodeObjectInfo = Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)

export const node = (classType: string, inputs: Readonly<Record<string, unknown>>) => ({
  class_type: classType,
  inputs
})

export const save = (source: string, prefix = "pic") =>
  node("SaveImage", { images: [source, 0], filename_prefix: prefix })

export const load = (image: string) => node("LoadImage", { image })

/** `Samples.txt2img` with one node changed. */
export const changed = (id: string, to: ReturnType<typeof node>): ApiWorkflow.ApiWorkflow => ({
  ...Samples.txt2img,
  [id]: to
})

/**
 * A dry run of the samples' classes, of ComfyUI's `PreviewImage`, which shows
 * images from the temp folder, and of `SaveAndPass`, a node pack's saver that
 * also hands its images on.
 */
export const sampleDryRun = Layer.unwrap(
  Effect.map(Effect.orDie(decodeObjectInfo(Samples.objectInfo)), (objectInfo) =>
    DryRun.layer({
      objectInfo: {
        ...objectInfo,
        PreviewImage: {
          name: "PreviewImage",
          output_node: true,
          input: { required: { images: ["IMAGE", {}] } },
          output: []
        },
        SaveAndPass: {
          name: "SaveAndPass",
          output_node: true,
          input: { required: { images: ["IMAGE", {}], filename_prefix: ["STRING", {}] } },
          output: ["IMAGE"]
        }
      },
      models: { checkpoints: ["v1-5-pruned-emaonly.safetensors"], embeddings: ["moody.pt", "mine/calm.safetensors"] }
    })
  )
)

export interface Request {
  readonly workflow: ApiWorkflow.ApiWorkflow
  readonly outputs?: ReadonlyArray<string>
}

export const run = (request: Request) =>
  Effect.flatMap(ComfyClient.ComfyClient, (comfy) => Stream.runCollect(comfy("Run", request)))

/** The images a run gives, by the node that gave them, as paths in ComfyUI's folders: `output/cats/tabby_00001_.png`. */
export const imagesOf = (request: Request) =>
  Effect.map(run(request), (events) =>
    Option.match(
      Array.findFirst(events, (event) => ComfySchema.RunEvent.guards.Succeeded(event)),
      {
        onNone: () => Record.empty<string, Array<string>>(),
        onSome: ({ outputs }) =>
          Record.map(outputs, (output, id) =>
            Array.map(
              ComfySchema.imagesOf({ [id]: output }),
              ({ filename, subfolder, type }) => `${type}/${subfolder === "" ? "" : `${subfolder}/`}${filename}`
            )
          )
      }
    )
  )

/** What `QueuePrompt` refuses a workflow with. */
export const refusal = (request: Request) =>
  Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
    comfy("QueuePrompt", request).pipe(
      Effect.flatMap((queued) => Effect.die(`queued ${queued.promptId}`)),
      Effect.catchTag("PromptValidationError", (error) => Effect.succeed(error))
    )
  )
