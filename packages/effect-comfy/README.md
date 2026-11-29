# effect-comfy

A [ComfyUI](https://github.com/comfyanonymous/ComfyUI) client built on [Effect](https://effect.website).

> Early days: nothing is published yet, and the API may change.

## Install

```sh
npm install effect-comfy effect
# or: bun add effect-comfy effect
```

`effect` (4.1.7 or newer in the 4.x line) is a peer dependency.

## Usage

`ComfyClient` is one function for every ComfyUI operation in `ComfyRpcs`. `Run` queues a workflow
(in ComfyUI's API format) and streams its progress until it succeeds or fails.

```ts
import { NodeRuntime, NodeSocket } from "@effect/platform-node"
import { Console, Effect, Layer, Stream } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient } from "effect-comfy"

declare const workflow: Record<string, unknown>

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  yield* Console.log(yield* comfy("GetSystemStats", undefined))
  yield* comfy("Run", { workflow }).pipe(Stream.runForEach(Console.log))
})

const Comfy = ComfyClient.layer({ baseUrl: new URL("http://127.0.0.1:8188") }).pipe(
  Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor])
)

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)
```

`ComfyClient.layerRemote({ url, token })` gives the same client over a WebSocket to a `ComfyHost`
(`comfy serve`), so the code above does not change when ComfyUI moves behind a host.
`ComfyClient.layerFromConnection` runs the client over a `ComfyConnection` you provide, so it can
share one connection with a `ComfyHost` in the same process.

## License

MIT
