/**
 * Your own service on top of ComfyUI, and how to test it without one.
 *
 * `Covers` paints an album cover for a title with a workflow saved in
 * ComfyUI, and turns ComfyUI's failures into its own error, so the rest of
 * your app never sees ComfyUI's. Its test, test/10-test-your-code.test.ts,
 * runs it against `FakeComfy` from effect-comfy/testing: a small ComfyUI
 * server in the test process that answers like the real one.
 *
 *   bun run example examples/src/10-test-your-code.ts "Night Drive"
 *
 * writes `night-drive.png` with the saved workflow `txt2img.json`, whose
 * settings name its positive prompt `prompt` (see 08-mcp-server.ts).
 *
 * Set `COMFYUI_URL` when ComfyUI is not at http://127.0.0.1:8188.
 */
import { NodeRuntime, NodeServices, NodeSocket } from "@effect/platform-node"
import {
  Array,
  Config,
  Console,
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Record,
  Result,
  Schema,
  Stdio,
  Stream,
  String
} from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { Template } from "effect-comfy/workflow"

/** A cover could not be made. `reason` says why, for a person to read. */
export class CoverFailed extends Schema.TaggedError<CoverFailed, { readonly brand: unique symbol }>()("CoverFailed", {
  title: Schema.String,
  reason: Schema.String
}) {
  override get message() {
    return `No cover for "${this.title}": ${this.reason}`
  }
}

/** Album covers, as PNG bytes. */
export class Covers extends Context.Service<
  Covers,
  { readonly make: (title: string) => Effect.Effect<Uint8Array, CoverFailed> }
>()("examples/Covers") {}

const decodeImage = Schema.decodeUnknownOption(ComfySchema.ImageRef)

const fail = (title: string, reason: string) => Effect.fail(new CoverFailed({ title, reason }))

/**
 * `Covers` with the saved workflow at `workflow`. It needs a `ComfyClient`;
 * which one (a real ComfyUI, a remote host, a fake) is for whoever provides
 * the layer to choose.
 */
export const layer = (options: { readonly workflow: string }) =>
  Layer.effect(
    Covers,
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient

      const make = Effect.fnUntraced(
        function* (title: string) {
          const path = yield* Schema.decodeEffect(ComfySchema.WorkflowPath)(options.workflow)
          const source = ComfySchema.TemplateSource.cases.Saved.make({ path })
          const prompt = `album cover for "${title}", bold typography, minimal`
          const outputs = yield* comfy("RunTemplate", { source, params: { prompt }, randomizeSeeds: true }).pipe(
            Stream.filterMap((event) =>
              ComfySchema.RunEvent.guards.Succeeded(event) ? Result.succeed(event.outputs) : Result.failVoid
            ),
            Stream.runHead
          )
          const images = Array.getSomes(
            Array.map(
              Array.flatMap(Option.toArray(outputs), (found) =>
                Array.flatMap(Record.values(found), (output) => output["images"] ?? [])
              ),
              (image) => decodeImage(image)
            )
          )
          return yield* Option.match(Array.head(images), {
            onNone: () => fail(title, "the workflow saved no image"),
            onSome: (image) => comfy("GetImage", image)
          })
        },
        // Each way ComfyUI can fail, as a reason. `Covers.of` takes only a
        // `CoverFailed`, so a new failure in a later effect-comfy is a compile
        // error here until it has a reason too.
        (effect, title) =>
          Effect.catchTags(effect, {
            SchemaError: () => fail(title, `"${options.workflow}" is not a saved workflow's path`),
            WorkflowNotFound: () => fail(title, `ComfyUI has no saved workflow "${options.workflow}"`),
            // A workflow saved from the editor is converted to the API format
            // first, which needs every node's class installed.
            ConversionFailed: (error) => fail(title, error.message),
            TemplateInvalid: (error) =>
              fail(
                title,
                Array.join(
                  Array.map(error.problems, (problem) => Template.describeProblem(problem)),
                  "; "
                )
              ),
            PromptValidationError: (error) => fail(title, `ComfyUI rejected the workflow: ${error.message}`),
            RunFailed: (error) => fail(title, `node ${error.nodeId ?? "?"} failed: ${error.message}`),
            RunInterrupted: () => fail(title, "someone interrupted it"),
            ComfyRequestError: (error) => fail(title, `ComfyUI did not answer: ${error.message}`),
            // These two come only from a client that talks to a ComfyHost
            // (07-share-comfyui.ts): the connection to it failed, or it
            // refused the token.
            RpcClientError: (error) => fail(title, `the host did not answer: ${error.message}`),
            Unauthorized: () => fail(title, "the host refused the token")
          })
      )

      return Covers.of({ make })
    })
  )

const fileName = (title: string) =>
  `${String.toLowerCase(Array.join(String.split(String.trim(title), /[^A-Za-z0-9]+/), "-"))}.png`

export const program = Effect.gen(function* () {
  const [title] = yield* (yield* Stdio.Stdio).args
  if (title === undefined) {
    return yield* Console.error('Usage: 10-test-your-code.ts "<album title>"')
  }
  const covers = yield* Covers
  const fs = yield* FileSystem.FileSystem
  yield* fs.writeFile(fileName(title), yield* covers.make(title))
  return yield* Console.log(`Saved ${fileName(title)}`)
}).pipe(
  Effect.catchTags({
    CoverFailed: (error) => Console.error(error.message),
    PlatformError: (error) => Console.error(error.message)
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
  program.pipe(
    Effect.provide([layer({ workflow: "txt2img.json" }).pipe(Layer.provide(ComfyLive)), NodeServices.layer]),
    NodeRuntime.runMain
  )
}
