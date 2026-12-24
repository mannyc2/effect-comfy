/**
 * Draw a workflow as a picture to share, the way ComfyUI's editor shows it.
 *
 *   bun run example examples/src/15-draw-a-workflow.ts portrait.json
 *     writes portrait.workflow.png beside it
 *   bun run example examples/src/15-draw-a-workflow.ts portrait.json "a fox in the snow"
 *     runs it first, with that text in its node called "Positive", and shows the
 *     images it made on the nodes that saved them
 *
 * There is no browser in this: `effect-comfy/draw` knows how the editor draws a
 * workflow, in its Nodes 2.0 look and in the classic one. It needs four packages
 * more than the rest of the library: `@effect-diagram/render`,
 * `@effect-diagram/scene`, `@effect-diagram/text` and `@resvg/resvg-wasm`.
 *
 * The picture holds the workflow, so ComfyUI opens it when it is dropped on the
 * editor. Pass `embed: false` for one that keeps your prompts to yourself.
 *
 * `comfy draw portrait.json` and `comfy draw job:last` do the same from the
 * command line, with a flag for all that this file writes down.
 *
 * Set `COMFYUI_URL` when ComfyUI is not at http://127.0.0.1:8188.
 */
import { NodeRuntime, NodeServices, NodeSocket } from "@effect/platform-node"
import { Array, Config, Console, Effect, FileSystem, Layer, Option, Path, Record, Schema, Stdio } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient, ComfyError, ComfySchema } from "effect-comfy"
import { Frame, WorkflowImage, WorkflowView } from "effect-comfy/draw"
import { EditorWorkflow, NodeSpec } from "effect-comfy/workflow"

const parseJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

/** What an editor-format workflow (already parsed) shows in the editor. */
export const viewOf = Effect.fnUntraced(function* (workflow: unknown) {
  const comfy = yield* ComfyClient.ComfyClient
  const editor = yield* EditorWorkflow.decode(workflow)

  // A workflow holds a node's values as a list and does not say what each is
  // called: that is in the definition of its class. A class the server lacks is
  // drawn all the same, with its values but not their names.
  const definitions = yield* Effect.forEach(
    EditorWorkflow.classTypes(editor),
    (nodeClass) => comfy("GetObjectInfo", { nodeClass }),
    { concurrency: 4 }
  )
  const specs = NodeSpec.fromObjectInfo(
    Record.fromEntries(Array.flatMap(definitions, (found) => Record.toEntries(found)))
  )
  return yield* WorkflowView.make(editor, specs)
})

/** Runs the workflow with this prompt, and gives the first image that each of its nodes saved. */
export const imagesOf = Effect.fnUntraced(function* (workflow: Record<string, unknown>, prompt: string) {
  const comfy = yield* ComfyClient.ComfyClient
  const outputs = yield* ComfySchema.outputsOf(
    comfy("RunTemplate", {
      source: ComfySchema.TemplateSource.cases.Inline.make({ workflow }),
      params: { "Positive.text": prompt }
    })
  )
  const images = yield* Effect.forEach(
    Record.keys(outputs),
    (node) =>
      Option.match(Array.head(ComfySchema.imagesOf(outputs, { nodeId: node })), {
        onNone: () => Effect.succeedNone,
        // `picture` reads the size and the kind of an image from its bytes.
        onSome: (image) =>
          Effect.map(comfy("GetImage", image), (bytes) =>
            Option.map(WorkflowView.picture(bytes), (picture) => [node, picture] as const)
          )
      }),
    { concurrency: 4 }
  )
  return Record.fromEntries(Array.getSomes(images))
})

/** Draws the workflow in the file `input`, run with `prompt` first when there is one, to the PNG `output`. */
export const drawFile = Effect.fnUntraced(function* (input: string, output: string, prompt: Option.Option<string>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const workflow = yield* Schema.decodeUnknownEffect(Schema.Record(Schema.String, Schema.Unknown))(
    yield* parseJson(yield* fs.readFileString(input))
  )
  const view = yield* viewOf(workflow)
  const pictures = yield* Option.match(prompt, {
    onNone: () => Effect.succeed({}),
    onSome: (text) => imagesOf(workflow, text)
  })

  const png = yield* WorkflowImage.png(WorkflowView.withPictures(view, pictures), {
    // The size that a link's preview has. Without one the picture is as large as
    // the workflow needs.
    size: Frame.sizes.og,
    frame: Frame.window({ title: path.basename(input, ".json"), caption: Option.getOrUndefined(prompt) })
    // `look: Look.classic` draws the classic canvas, and `theme` takes
    // `Theme.light` or one exported from ComfyUI's settings (`Theme.fromFile`).
  })
  yield* fs.writeFile(output, png)
  return yield* Console.log(`Drew ${view.nodes.length} nodes in ${output}`)
})

export const program = Effect.gen(function* () {
  const [input, prompt] = yield* (yield* Stdio.Stdio).args
  if (input === undefined) {
    return yield* Console.error("Usage: 15-draw-a-workflow.ts <workflow.json> [prompt]")
  }
  const path = yield* Path.Path
  const parsed = path.parse(input)
  const output = path.join(parsed.dir, `${parsed.name}.workflow.png`)
  return yield* drawFile(input, output, Option.fromUndefinedOr(prompt))
}).pipe(
  Effect.catchTags({
    PlatformError: (error) => Console.error(error.message),
    SchemaError: (error) => Console.error(`Not a workflow file: ${error.message}`),
    // A file in the API format has no layout to draw: `EditorWorkflow.fromApi`
    // gives it one.
    ConversionFailed: (error) => Console.error(EditorWorkflow.describeProblem(error.problems[0])),
    TemplateInvalid: (error) => Console.error(error.message),
    PromptValidationError: (error) => Console.error(ComfyError.formatValidationError(error)),
    RunFailed: (error) => Console.error(`Node ${error.nodeId ?? "?"} failed: ${error.message}`),
    DrawFailed: (error) => Console.error(error.message)
  })
)

// -----------------------------------------------------------------------------
// Wiring
// -----------------------------------------------------------------------------

const ComfyLive = Layer.unwrap(
  Effect.map(Config.URL("COMFYUI_URL").pipe(Config.withDefault(new URL("http://127.0.0.1:8188"))), (baseUrl) =>
    ComfyClient.layer({ baseUrl })
  )
).pipe(Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor]))

// The typefaces and the rasterizer, from the files of the packages.
const DrawLive = WorkflowImage.layer.pipe(Layer.provideMerge(NodeServices.layer))

if (import.meta.main) {
  program.pipe(Effect.provide([ComfyLive, DrawLive]), NodeRuntime.runMain)
}
