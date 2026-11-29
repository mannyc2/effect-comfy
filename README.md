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

## Development

Requires [Bun](https://bun.sh) 1.4.5 or newer and Node 22.19 or newer.

```sh
bun install     # also patches TypeScript and oxlint with the Effect language service
bun run check   # typecheck, lint, test, build
```

Effect's source, at the version this package pins, is vendored in `repos/effect` (a squashed
`git subtree`) so you and coding agents can read it. After bumping `effect`, run
`bun run sources:update`.

Conventions, tooling and the release process are in [AGENTS.md](./AGENTS.md).

## License

MIT
