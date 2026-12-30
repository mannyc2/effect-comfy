/**
 * A workflow in either of ComfyUI's two formats: as its editor saves it
 * (File > Save, the `workflow` a PNG holds) or in the API format (File >
 * Export (API), a PNG's `prompt`). Which of them a file is in is for this
 * module to tell. `RunTemplate` and `DescribeTemplate` take both.
 *
 * @since 0.0.13
 */
import { Effect, FileSystem, Option, Schema } from "effect"
import * as Png from "../internal/png.ts"
import { PythonJson } from "../internal/pythonJson.ts"
import * as ApiWorkflow from "./ApiWorkflow.ts"
import * as EditorWorkflow from "./EditorWorkflow.ts"
import * as Format from "./internal/format.ts"
import * as PngMetadata from "./PngMetadata.ts"

/**
 * A workflow in either format. `decode` reads one, and says of a broken one
 * only what is wrong with it in the format it is in.
 *
 * @since 0.0.13
 * @category models
 */
export const Workflow = Schema.Union([ApiWorkflow.ApiWorkflow, EditorWorkflow.EditorWorkflow])

/**
 * @since 0.0.13
 * @category models
 */
export type Workflow = typeof Workflow.Type

/**
 * What was read is not a workflow. The message says what is wrong with it, and
 * what to do.
 *
 * @since 0.0.13
 * @category errors
 */
export class InvalidWorkflow extends Schema.TaggedError<InvalidWorkflow, { readonly brand: unique symbol }>()(
  "InvalidWorkflow",
  { message: Schema.String }
) {}

/**
 * Whether a workflow is as the editor saves it, rather than in the API format.
 *
 * **Example** (Telling the two formats apart)
 *
 * ```ts import.meta.vitest
 * import { Samples } from "effect-comfy/testing"
 * import { Workflow } from "effect-comfy/workflow"
 *
 * Workflow.isEditor(Samples.txt2imgEditor) // => true
 * Workflow.isEditor(Samples.txt2img) // => false
 * ```
 *
 * @since 0.0.13
 * @category guards
 */
export const isEditor = (workflow: Workflow): workflow is EditorWorkflow.EditorWorkflow => Format.isEditor(workflow)

/**
 * The class of each node, each class once, whichever format the workflow is in.
 *
 * @since 0.0.13
 * @category reading
 */
export const classTypes = (workflow: Workflow): ReadonlyArray<string> =>
  isEditor(workflow) ? EditorWorkflow.classTypes(workflow) : ApiWorkflow.classTypes(workflow)

const decodeApi = Schema.decodeUnknownEffect(ApiWorkflow.ApiWorkflow)
const decodeEditor = Schema.decodeUnknownEffect(EditorWorkflow.EditorWorkflow)

// Only the format it is in says what is wrong with it.
const decodeOne = (input: unknown): Effect.Effect<Workflow, Schema.SchemaError> =>
  Format.isEditor(input) ? decodeEditor(input) : decodeApi(input)

/**
 * Reads parsed JSON as a workflow, in whichever format it is.
 *
 * **Example** (Reading a workflow, and what is no workflow)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { Workflow } from "effect-comfy/workflow"
 *
 * const workflow = Effect.runSync(Workflow.decode(Samples.upscale))
 * Workflow.classTypes(workflow) // => ["LoadImage", "ImageScaleBy", "SaveImage"]
 *
 * const refused = Effect.runSync(Effect.flip(Workflow.decode({ prompt: Samples.upscale })))
 * refused.message // => "This is what is sent to ComfyUI to queue a workflow, not the workflow. Give what its prompt field holds."
 * ```
 *
 * @since 0.0.13
 * @category decoding
 */
export const decode = (input: unknown): Effect.Effect<Workflow, InvalidWorkflow> =>
  Effect.mapError(decodeOne(input), ({ message }) => new InvalidWorkflow({ message }))

const parse = Schema.decodeEffect(PythonJson)

// What is wrong with the JSON could quote the text, so `unreadable` is said of it.
const read = (json: string, unreadable: string): Effect.Effect<Workflow, InvalidWorkflow> =>
  parse(json).pipe(
    Effect.mapError(() => new InvalidWorkflow({ message: unreadable })),
    Effect.flatMap((input) => decode(input))
  )

/**
 * Reads the text of a workflow file, in whichever format it is. A `NaN` or an
 * infinity, which Python writes though JSON has neither, is read as `null`.
 *
 * **Example** (Running a file without knowing its format)
 *
 * ```ts import.meta.vitest
 * import { Effect, Stream } from "effect"
 * import { ComfyClient } from "effect-comfy"
 * import { FakeComfy, Samples } from "effect-comfy/testing"
 * import { Workflow } from "effect-comfy/workflow"
 *
 * const file = JSON.stringify(Samples.txt2imgEditor)
 *
 * const program = Effect.gen(function* () {
 *   const comfy = yield* ComfyClient.ComfyClient
 *   const workflow = yield* Workflow.fromJson(file)
 *   const events = yield* Stream.runCollect(
 *     comfy("RunTemplate", { source: { _tag: "Inline", workflow }, params: { "6.text": "a red fox" } })
 *   )
 *   return events.at(-1)?._tag
 * })
 *
 * await Effect.runPromise(program.pipe(Effect.provide(FakeComfy.layerClient))) // => "Succeeded"
 * ```
 *
 * @since 0.0.13
 * @category decoding
 */
export const fromJson = (json: string): Effect.Effect<Workflow, InvalidWorkflow> =>
  read(
    json,
    "This is neither JSON nor a PNG, the two kinds of file that a workflow is read from. If ComfyUI made it, open it there, and save the workflow as a file."
  )

/**
 * Reads a workflow file: JSON in either format, or a PNG that ComfyUI saved. Its
 * bytes say which it is, not its name.
 *
 * A PNG can hold two workflows: what ComfyUI ran, in the API format, and what
 * the editor had open. It is read as what ran, or as the other when it holds
 * that alone, as a picture of a workflow does. `prefer: "editor"` turns that
 * around, for what shows the workflow rather than runs it.
 *
 * **Example** (Reading the workflow a picture was made with)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { Workflow } from "effect-comfy/workflow"
 *
 * const png = Samples.png(
 *   Samples.pngText("prompt", JSON.stringify(Samples.txt2img)),
 *   Samples.pngText("workflow", JSON.stringify(Samples.txt2imgEditor))
 * )
 *
 * Workflow.isEditor(Effect.runSync(Workflow.fromBytes(png))) // => false
 * Workflow.isEditor(Effect.runSync(Workflow.fromBytes(png, { prefer: "editor" }))) // => true
 * ```
 *
 * @since 0.0.13
 * @category decoding
 */
export const fromBytes = Effect.fnUntraced(
  function* (bytes: Uint8Array, options?: { readonly prefer?: "api" | "editor" | undefined }) {
    if (!Png.isPng(bytes)) {
      return yield* fromJson(new TextDecoder().decode(bytes))
    }
    const wantsGraph = options?.prefer === "editor" || Option.isNone(yield* PngMetadata.text(bytes, "prompt"))
    return yield* Option.match(wantsGraph ? yield* PngMetadata.text(bytes, "workflow") : Option.none(), {
      onNone: () => PngMetadata.workflow(bytes),
      onSome: (graph) => read(graph, "The workflow in this PNG is not JSON that can be read.")
    })
  },
  Effect.catchTag("InvalidPng", ({ message }) => new InvalidWorkflow({ message }))
)

/**
 * Reads the workflow file at `path`: JSON in either format, or a PNG that
 * ComfyUI saved, as `fromBytes` reads its bytes.
 *
 * **Example** (Running a workflow from a file)
 *
 * ```ts import.meta.vitest
 * import { Effect, FileSystem } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { Workflow } from "effect-comfy/workflow"
 *
 * // In a program of your own: NodeServices.layer, or BunServices.layer.
 * const Files = FileSystem.layerNoop({
 *   readFile: () => Effect.succeed(new TextEncoder().encode(JSON.stringify(Samples.upscale)))
 * })
 *
 * const workflow = await Effect.runPromise(Effect.provide(Workflow.fromFile("workflow.json"), Files))
 * Workflow.classTypes(workflow) // => ["LoadImage", "ImageScaleBy", "SaveImage"]
 * ```
 *
 * @since 0.0.16
 * @category decoding
 */
export const fromFile = Effect.fnUntraced(function* (
  path: string,
  options?: { readonly prefer?: "api" | "editor" | undefined }
) {
  const fs = yield* FileSystem.FileSystem
  return yield* fromBytes(yield* fs.readFile(path), options)
})
