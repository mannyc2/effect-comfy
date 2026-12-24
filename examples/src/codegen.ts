/**
 * Write the node classes your project uses, as your ComfyUI server defines
 * them, as a TypeScript module with a function for each, to write workflows
 * with (see 03-build-a-workflow.ts).
 *
 *   bun run example examples/src/codegen.ts src/nodes.ts
 *
 * Run it again when you use another class, add custom nodes or update
 * ComfyUI; it writes the file only when it changes. The file records a hash
 * of each class, so `--check` can tell which classes changed since it was
 * written: rerun it in CI with `--check` to catch that.
 *
 * Set `COMFYUI_URL` when ComfyUI is not at http://127.0.0.1:8188.
 */
import { NodeRuntime, NodeServices, NodeSocket } from "@effect/platform-node"
import { Array, Config, Console, Effect, Layer, Option, Record, Stdio } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient } from "effect-comfy"
import { NodeCodegen } from "effect-comfy/graph"

/** The node classes 03-build-a-workflow.ts uses. Add a class here before you use it. */
export const nodeClasses = [
  "CheckpointLoaderSimple",
  "CLIPTextEncode",
  "EmptyLatentImage",
  "ImageScaleBy",
  "KSampler",
  "SaveImage",
  "VAEDecode"
]

/** The server's definitions of `nodeClasses`, and how to write them. */
export const serverClasses = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  // Each class asked for alone, a few at a time, rather than every class the
  // server has, which is megabytes with many custom nodes. A class the server
  // lacks fails with `MissingNodeClasses`, naming it.
  const specs = yield* NodeCodegen.fetchClasses(nodeClasses, (nodeClass) => comfy("GetObjectInfo", { nodeClass }))
  const { comfyui_version } = (yield* comfy("GetSystemStats")).system
  return {
    specs,
    options: {
      // Where the generated file imports `Graph` from.
      importFrom: "effect-comfy/graph",
      ...(comfyui_version === undefined ? {} : { comfyui: comfyui_version })
    }
  }
})

/** The module `codegen` writes, as text. */
export const generateNodes = Effect.map(serverClasses, ({ options, specs }) => NodeCodegen.generate(specs, options))

export const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  const check = Array.contains(args, "--check")
  const out = Array.findFirst(args, (arg) => arg !== "--check")
  if (Option.isNone(out)) {
    return yield* Console.error("Usage: codegen.ts <file.ts> [--check]")
  }
  const { options, specs } = yield* serverClasses
  if (!check) {
    const written = yield* NodeCodegen.sync(out.value, specs, options)
    return yield* Console.log(
      written ? `Wrote ${Record.size(specs)} node classes to ${out.value}` : `${out.value} is up to date`
    )
  }
  // Compares the hashes the file records with the server's classes now, and
  // fails with `Outdated`, naming the classes that changed, are new or are
  // gone, or with `Unreadable` for a file codegen.ts did not write. Failing
  // makes the process exit non-zero, which fails a CI step.
  yield* NodeCodegen.check(out.value, specs)
  return yield* Console.log(`${out.value} is up to date`)
})

const ComfyLive = Layer.unwrap(
  Effect.map(Config.URL("COMFYUI_URL").pipe(Config.withDefault(new URL("http://127.0.0.1:8188"))), (baseUrl) =>
    ComfyClient.layer({ baseUrl })
  )
).pipe(Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor]))

if (import.meta.main) {
  program.pipe(Effect.provide([ComfyLive, NodeServices.layer]), NodeRuntime.runMain)
}
