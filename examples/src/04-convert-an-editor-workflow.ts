/**
 * Convert a workflow saved from ComfyUI's editor into the API format.
 *
 * ComfyUI has two formats. File > Save writes the editor format: nodes with
 * positions, links as a list, and widget values in an order only the node's
 * class explains. `POST /prompt` takes the API format: each node's inputs by
 * name. ComfyUI's editor converts one to the other in the browser when you
 * press Queue; `EditorWorkflow.toApi` does the same without one.
 *
 *   bun run example examples/src/04-convert-an-editor-workflow.ts portrait.json
 *     writes portrait.api.json beside it
 *
 * You rarely need this to run a workflow: `Run` needs the API format, but
 * `RunTemplate` and `DescribeTemplate` take either and convert for you (see
 * 02-run-a-saved-workflow.ts). Convert when you want the API format itself,
 * to commit it, diff it, or edit it as JSON.
 *
 * Converting needs only the node classes, not a running server: give
 * `NodeSpec.fromObjectInfo` a node list saved with
 * `comfy get-object-info > object_info.json`, or run
 * `comfy convert workflow.json --object-info object_info.json`.
 *
 * Set `COMFYUI_URL` when ComfyUI is not at http://127.0.0.1:8188.
 */
import { NodeRuntime, NodeServices, NodeSocket } from "@effect/platform-node"
import { Array, Config, Console, Effect, FileSystem, Layer, Path, Record, Schema, Stdio } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient } from "effect-comfy"
import { EditorWorkflow, NodeSpec } from "effect-comfy/workflow"

// Read and write JSON through `Schema`, so a file that is not JSON fails with
// a `SchemaError` rather than throwing.
const JsonFile = Schema.fromJsonString(Schema.Unknown, { space: 2 })
const parseJson = Schema.decodeUnknownEffect(JsonFile)
const writeJson = Schema.encodeEffect(JsonFile)

/** Converts an editor-format workflow (already parsed) to the API format. */
export const toApiFormat = Effect.fnUntraced(function* (workflow: unknown) {
  const comfy = yield* ComfyClient.ComfyClient

  // Decoding checks the shape and fails with `ConversionFailed` when this is
  // not an editor-format workflow at all (an API-format one, for instance).
  const editor = yield* EditorWorkflow.decode(workflow)

  // Converting needs the definition of each node class the workflow uses: the
  // order of a node's widget values comes from its class. Asking for just
  // those classes is much smaller than `GetObjectInfo` for all of them. A
  // class the server lacks comes back empty, and `toApi` reports it.
  const definitions = yield* Effect.forEach(
    EditorWorkflow.classTypes(editor),
    (nodeClass) => comfy("GetObjectInfo", { nodeClass }),
    { concurrency: 4 }
  )
  const specs = NodeSpec.fromObjectInfo(
    Record.fromEntries(Array.flatMap(definitions, (found) => Record.toEntries(found)))
  )

  // Mirrors what the editor sends when you press Queue: reroutes and
  // primitive nodes resolved, muted and bypassed nodes left out, subgraphs
  // expanded. Anything it cannot convert faithfully is listed, all at once,
  // in `ConversionFailed`.
  return yield* EditorWorkflow.toApi(editor, specs)
})

/** Converts the editor-format file `input` and writes the result to `output`. */
export const convertFile = Effect.fnUntraced(function* (input: string, output: string) {
  const fs = yield* FileSystem.FileSystem
  const json = yield* parseJson(yield* fs.readFileString(input))
  // The two formats are told apart without decoding: the editor format has
  // a `nodes` list, the API format is keyed by node id.
  if (!EditorWorkflow.isEditorFormat(json)) {
    return yield* Console.log(`${input} is already in the API format`)
  }
  const api = yield* toApiFormat(json)
  yield* fs.writeFileString(output, yield* writeJson(api))
  return yield* Console.log(`Wrote ${Record.size(api)} nodes to ${output}`)
})

export const program = Effect.gen(function* () {
  const [input, output] = yield* (yield* Stdio.Stdio).args
  if (input === undefined) {
    return yield* Console.error("Usage: 04-convert-an-editor-workflow.ts <workflow.json> [out.json]")
  }
  const path = yield* Path.Path
  const parsed = path.parse(input)
  return yield* convertFile(input, output ?? path.join(parsed.dir, `${parsed.name}.api.json`))
}).pipe(
  Effect.catchTags({
    // The file is missing or unreadable.
    PlatformError: (error) => Console.error(error.message),
    // The file is not JSON.
    SchemaError: (error) => Console.error(`Not a JSON file: ${error.message}`),
    // Every reason the workflow could not be converted, each with what to do.
    ConversionFailed: (error) =>
      Effect.forEach(error.problems, (problem) => Console.error(`- ${EditorWorkflow.describeProblem(problem)}`), {
        discard: true
      })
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
