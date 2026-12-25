import { NodeRuntime, NodeServices, NodeSocket } from "@effect/platform-node"
import { Console, Effect, FileSystem, Layer, Stream } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { workflow } from "../workflow.ts"

const Comfy = ComfyClient.layer({ baseUrl: new URL("http://127.0.0.1:8188") }).pipe(
  Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor])
)

const save = Effect.fnUntraced(function* (outputs: ComfySchema.Outputs) {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem
  for (const image of ComfySchema.imagesOf(outputs)) {
    yield* fs.writeFile(image.filename, yield* comfy("GetImage", image))
  }
})

// ---cut---
const tell = ComfySchema.RunEvent.match({
  Queued: ({ queueNumber }) => Console.log("number", queueNumber),
  Started: () => Console.log("it starts"),
  Cached: ({ nodes }) => Console.log("skips", nodes.length),
  Executing: ({ nodeId }) => Console.log("node", nodeId),
  Progress: ({ max, value }) => Console.log("step", value, "of", max),
  ProgressState: () => Effect.void,
  Preview: () => Effect.void,
  Executed: ({ nodeId }) => Console.log("a file from", nodeId),
  Succeeded: ({ outputs }) => save(outputs)
})

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const events = comfy("Run", { workflow })
  yield* Stream.runForEach(events, (event) => tell(event))
})

// ---cut-after---
program.pipe(Effect.provide([Comfy, NodeServices.layer]), NodeRuntime.runMain)
