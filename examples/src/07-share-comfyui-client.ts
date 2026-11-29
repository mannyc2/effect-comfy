/**
 * Use ComfyUI through a host started by 07-share-comfyui.ts.
 *
 *   COMFY_HOST_TOKEN=pick-a-long-secret bun run example examples/src/07-share-comfyui-client.ts
 *
 * The program needs a `ComfyClient` and nothing else, as in every other
 * example: only the layer at the bottom differs. Swap `ComfyClient.layer` for
 * `ComfyClient.layerRemote` and the same code runs through the host.
 *
 * Set `COMFY_HOST_URL` when the host is not at ws://127.0.0.1:8189/rpc.
 */
import { NodeRuntime, NodeSocket } from "@effect/platform-node"
import { Array, Config, Console, Effect, Layer } from "effect"
import { ComfyClient } from "effect-comfy"

/** A short report on the server: version, devices, models and queue. */
export const report = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const stats = yield* comfy("GetSystemStats", undefined)
  const checkpoints = yield* comfy("ListModels", { folder: "checkpoints" })
  const queue = yield* comfy("GetQueue", undefined)
  const devices = Array.map(stats.devices, (device) => device.name)
  yield* Console.log(`ComfyUI ${stats.system.comfyui_version ?? "(version unknown)"} on ${stats.system.os}`)
  yield* Console.log(`Devices: ${Array.join(devices, ", ")}`)
  yield* Console.log(`${checkpoints.length} checkpoint(s), ${queue.pending.length} prompt(s) waiting`)
  return { stats, checkpoints, queue }
})

export const program = report.pipe(
  Effect.asVoid,
  Effect.catchTags({
    // The host refused the token. Every call would fail the same way, so
    // there is nothing to retry.
    Unauthorized: () => Console.error("The host refused the token. Check COMFY_HOST_TOKEN on both sides.")
  })
)

// -----------------------------------------------------------------------------
// Wiring
// -----------------------------------------------------------------------------

// `ComfyClient.layerRemote` connects to the host's WebSocket, sends the token
// on the handshake (which needs Node's or Bun's WebSocket: a browser's cannot
// send headers), and reconnects if the connection drops.
const ComfyRemote = Layer.unwrap(
  Effect.gen(function* () {
    const token = yield* Config.Redacted("COMFY_HOST_TOKEN")
    const url = yield* Config.String("COMFY_HOST_URL").pipe(Config.withDefault("ws://127.0.0.1:8189/rpc"))
    return ComfyClient.layerRemote({ url, token })
  })
).pipe(Layer.provide(NodeSocket.layerWebSocketConstructor))

if (import.meta.main) {
  program.pipe(Effect.provide(ComfyRemote), NodeRuntime.runMain)
}
