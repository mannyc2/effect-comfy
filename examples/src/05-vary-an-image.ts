/**
 * Make variations of an image ComfyUI made, from the image file alone.
 *
 * Every PNG that ComfyUI's SaveImage writes carries the workflow that made
 * it. This reads it back and runs it again with new seeds, and with any
 * other changes you name, then saves the new images beside the original:
 *
 *   bun run example examples/src/05-vary-an-image.ts ComfyUI_00001_.png
 *   bun run example examples/src/05-vary-an-image.ts ComfyUI_00001_.png Positive.text="a fox at night" KSampler.steps=30
 *
 * Names work as in 02-run-a-saved-workflow.ts: `<node id>.<input>`, or
 * `<node title>.<input>`.
 *
 * Set `COMFYUI_URL` when ComfyUI is not at http://127.0.0.1:8188.
 */
import { NodeRuntime, NodeServices, NodeSocket } from "@effect/platform-node"
import {
  Array,
  Config,
  Console,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Record,
  Result,
  Schema,
  Stdio,
  Stream,
  String
} from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { PngMetadata, Template } from "effect-comfy/workflow"

// The images in a finished prompt's outputs (see 01-generate-an-image.ts).
const decodeImage = Schema.decodeUnknownOption(ComfySchema.ImageRef)
const imagesIn = (outputs: Readonly<Record<string, ComfySchema.NodeOutput>>) =>
  Array.getSomes(
    Array.map(
      Array.flatMap(Record.values(outputs), (output) => output["images"] ?? []),
      (image) => decodeImage(image)
    )
  )

/**
 * Runs the workflow stored in the PNG at `file` again, with new seeds and
 * `texts` (`name=value`, as typed), and saves what it makes in `outDir`.
 */
export const vary = Effect.fnUntraced(function* (options: {
  readonly file: string
  readonly texts: Readonly<Record<string, string>>
  readonly outDir: string
}) {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  // The API-format workflow from the PNG's `prompt` chunk. A PNG that
  // ComfyUI did not save, or that lost its text chunks (most image editors
  // and many upload sites strip them), fails with `InvalidPng`.
  const workflow = yield* PngMetadata.workflow(yield* fs.readFile(options.file))

  // Run it as an inline template, so `params` can change any input by name.
  // `DescribeTemplate` says what type each input has, which is how text such
  // as "30" becomes the number 30.
  const source = ComfySchema.TemplateSource.cases.Inline.make({ workflow })
  const { parameters } = yield* comfy("DescribeTemplate", { source })
  const params = Template.valuesFromText(parameters, options.texts)

  // `randomizeSeeds` gives every seed not in `params` a new value, so each
  // run is a new variation. Name a seed (`KSampler.seed=7`) to fix it.
  const outputs = yield* comfy("RunTemplate", { source, params, randomizeSeeds: true }).pipe(
    Stream.filterMap((event) =>
      ComfySchema.RunEvent.guards.Succeeded(event) ? Result.succeed(event.outputs) : Result.failVoid
    ),
    Stream.runHead
  )

  yield* fs.makeDirectory(options.outDir, { recursive: true })
  const images = Option.match(outputs, { onNone: () => [], onSome: (found) => imagesIn(found) })
  return yield* Effect.forEach(images, (image) =>
    Effect.gen(function* () {
      const file = path.join(options.outDir, image.filename)
      yield* fs.writeFile(file, yield* comfy("GetImage", image))
      yield* Console.log(`Saved ${file}`)
      return file
    })
  )
})

// `name=value` arguments, split at the first `=`.
const parseValues = (args: ReadonlyArray<string>): Record<string, string> =>
  Record.fromEntries(
    Array.map(args, (arg) => {
      const [name, ...rest] = String.split(arg, "=")
      return [name, Array.join(rest, "=")]
    })
  )

export const program = Effect.gen(function* () {
  const [file, ...values] = yield* (yield* Stdio.Stdio).args
  if (file === undefined) {
    return yield* Console.error("Usage: 05-vary-an-image.ts <image.png> [name=value ...]")
  }
  const path = yield* Path.Path
  return yield* vary({ file, texts: parseValues(values), outDir: path.dirname(file) })
}).pipe(
  Effect.catchTags({
    PlatformError: (error) => Console.error(error.message),
    InvalidPng: (error) => Console.error(error.message),
    TemplateInvalid: (error) =>
      Effect.forEach(error.problems, (problem) => Console.error(`- ${Template.describeProblem(problem)}`), {
        discard: true
      }),
    PromptValidationError: (error) => Console.error("ComfyUI rejected the workflow:", error.nodeErrors),
    RunFailed: (error) => Console.error(`Node ${error.nodeId ?? "?"} failed: ${error.message}`)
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

if (import.meta.main) {
  program.pipe(Effect.provide([ComfyLive, NodeServices.layer]), NodeRuntime.runMain)
}
