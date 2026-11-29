# effect-comfy

A [ComfyUI](https://github.com/comfyanonymous/ComfyUI) client built on [Effect](https://effect.website).

> Early days: the package is a placeholder while the client is built. Nothing is published yet.

## Install

```sh
npm install effect-comfy effect
# or: bun add effect-comfy effect
```

`effect` (4.1.7 or newer in the 4.x line) is a peer dependency.

## Usage

```ts
import { Effect } from "effect"
import { ComfyClient } from "effect-comfy"

const program = Effect.gen(function* () {
  const client = yield* ComfyClient.ComfyClient
  return client.endpoint("/prompt").href
})

program.pipe(Effect.provide(ComfyClient.layer({ baseUrl: new URL("http://127.0.0.1:8188") })), Effect.runPromise)
```

## License

MIT
