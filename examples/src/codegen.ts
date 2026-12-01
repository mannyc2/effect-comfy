/**
 * Write your ComfyUI server's node classes as a TypeScript module of `Graph`
 * nodes, for `Graph.build` (see 03-build-a-workflow.ts).
 *
 *   bun run example examples/src/codegen.ts src/nodes.ts
 *
 * Run it again when you add custom nodes or update ComfyUI. The file records
 * a hash of each class, so `NodeCodegen.drift` can tell which classes changed
 * since it was written: rerun it in CI with `--check` to catch that.
 *
 * Set `COMFYUI_URL` when ComfyUI is not at http://127.0.0.1:8188.
 */
import { NodeRuntime, NodeServices, NodeSocket } from "@effect/platform-node"
import { Array, Config, Console, Effect, FileSystem, Layer, Option, Record, Stdio } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient } from "effect-comfy"
import { NodeCodegen } from "effect-comfy/graph"
import { NodeSpec } from "effect-comfy/workflow"

/** The module `codegen` writes for the server's node classes, as text. */
export const generateNodes = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  // Every node class the server has, custom nodes included, with each input's
  // type, range, choices and tooltip.
  const definitions = yield* comfy("GetObjectInfo", {})
  const { comfyui_version } = (yield* comfy("GetSystemStats", undefined)).system
  return NodeCodegen.generate(NodeSpec.fromObjectInfo(definitions), {
    // Where the generated file imports `Graph` from.
    importFrom: "effect-comfy/graph",
    ...(comfyui_version === undefined ? {} : { comfyui: comfyui_version })
  })
})

export const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  const check = Array.contains(args, "--check")
  const out = Array.findFirst(args, (arg) => arg !== "--check")
  if (Option.isNone(out)) {
    return yield* Console.error("Usage: codegen.ts <file.ts> [--check]")
  }
  const fs = yield* FileSystem.FileSystem
  const generated = yield* generateNodes
  if (!check) {
    yield* fs.writeFileString(out.value, generated.source)
    return yield* Console.log(`Wrote ${Record.size(generated.hashes)} node classes to ${out.value}`)
  }
  // Compare the hashes the file recorded with the server's classes now.
  const recorded = NodeCodegen.recordedHashes(yield* fs.readFileString(out.value))
  // A file whose hashes cannot be read was not written by codegen.ts, or was
  // edited by hand; comparing it would call every class new.
  if (Option.isNone(recorded)) {
    return yield* new NodeCodegen.Unreadable({ file: out.value })
  }
  const changes = NodeCodegen.drift(recorded.value, generated.hashes)
  if (NodeCodegen.isUpToDate(changes)) {
    return yield* Console.log(`${out.value} is up to date`)
  }
  // `Outdated` names the classes added, removed and changed. Failing makes
  // the process exit non-zero, which fails a CI step.
  return yield* new NodeCodegen.Outdated({ file: out.value, ...changes })
})

const ComfyLive = Layer.unwrap(
  Effect.map(Config.URL("COMFYUI_URL").pipe(Config.withDefault(new URL("http://127.0.0.1:8188"))), (baseUrl) =>
    ComfyClient.layer({ baseUrl })
  )
).pipe(Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor]))

if (import.meta.main) {
  program.pipe(Effect.provide([ComfyLive, NodeServices.layer]), NodeRuntime.runMain)
}
