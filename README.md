# effect-comfy

A [ComfyUI](https://github.com/comfyanonymous/ComfyUI) client built on [Effect](https://effect.website).

> Early days: the API may change.

## Packages

| Package            | Folder                                           | npm                                                                |
| ------------------ | ------------------------------------------------ | ------------------------------------------------------------------ |
| `effect-comfy`     | [packages/effect-comfy](./packages/effect-comfy) | [effect-comfy](https://www.npmjs.com/package/effect-comfy)         |
| `effect-comfy-cli` | [apps/cli](./apps/cli)                           | [effect-comfy-cli](https://www.npmjs.com/package/effect-comfy-cli) |

Usage is in the package's [README](./packages/effect-comfy/README.md), and runnable
[examples](./examples/README.md) cover the common tasks, from a first image to testing your own
code against a fake ComfyUI.

## The `comfy` command

`apps/cli` is published to npm as `effect-comfy-cli`, which installs the `comfy` command
(`npm install --global effect-comfy-cli`). From a checkout, `bun run comfy` runs it from source:

```sh
bun run comfy --help
bun run comfy get-queue
bun run comfy run workflow.json --out ./images   # a workflow saved or exported from ComfyUI
bun run comfy run saved:portraits/fox.json       # a workflow saved in ComfyUI
bun run comfy run gallery:default                # a template from ComfyUI's gallery
bun run comfy list-workflows                     # the workflows saved in ComfyUI
bun run comfy move-workflow --from fox.json --to portraits/fox.json --yes  # --yes on commands that change data
bun run comfy run workflow.json --set Positive.text="a cat" --set 3.steps=30
bun run comfy run output.png --randomize-seeds   # rerun an image ComfyUI saved
bun run comfy run workflow.json --params         # what --set can change
bun run comfy upload-image ./cat.png             # upload a local image to ComfyUI's input folder
bun run comfy get-image ComfyUI_00001_.png --out ./cat-out.png  # download a stored file from ComfyUI
bun run comfy codegen --out src/nodes.ts         # the server's node classes, for Graph.build
bun run comfy codegen --out src/nodes.ts --from-workflows workflow.json --classes KSampler  # just those
bun run comfy convert workflow.json --out workflow.api.json  # editor format to API format
bun run comfy to-ts workflow.json --out src/workflow.ts  # a workflow as Graph code, against src/nodes.ts
bun run comfy get-object-info > object_info.json # save the server's node list...
bun run comfy codegen --out src/nodes.ts --check --object-info object_info.json  # ...and use it offline
bun run comfy mcp                                # MCP tools over stdio
bun run comfy mcp --readonly                     # read-only MCP tools only (no workflows or mutations)
bun run comfy mcp portrait.json                  # plus a portrait tool taking its inputs
COMFY_HOST_TOKEN=... bun run comfy serve         # RPC host on ws://127.0.0.1:8189/rpc
```

`COMFYUI_URL` (default `http://127.0.0.1:8188`) picks the ComfyUI server, and `COMFYUI_USER` the
user whose saved workflows to read on a server started with `--multi-user`. With `COMFY_HOST_URL` and
`COMFY_HOST_TOKEN` set, every command except `serve` goes through a `comfy serve` host instead.
`serve` needs `COMFY_HOST_TOKEN` too (for example `export COMFY_HOST_TOKEN=$(openssl rand -base64 32)`),
and never prints it. It listens on 127.0.0.1 and bounds each WebSocket message to 32 MiB by default
(`--max-payload` or `COMFY_HOST_MAX_PAYLOAD`, in bytes, at least 1); with `--listen 0.0.0.0` other
machines can connect, and since the WebSocket is not encrypted, it warns that the token crosses the
network in the clear. For a browser page, which cannot send the token as a header,
`--session-path /session` adds a route where the page posts the token once for an `HttpOnly`
session cookie, and `--cookie-auth` lets that cookie open `/rpc`. A page on the host's own origin may call it; one on
another origin of the same site needs `--allowed-origin https://app.example.com` (repeatable). A
`--config` file takes `sessionPath`, `cookieAuth` and `allowedOrigins`, which the flags override.

`codegen`, `convert` and `to-ts` need only the server's node list. Given `--object-info` and a list
saved with `comfy get-object-info > object_info.json`, they call no server, so they run in CI or a
build step with no ComfyUI. A node list read from a file does not say which ComfyUI it came from, so `codegen`
records no version then.

## Development

Requires [Bun](https://bun.sh) 1.4.5 or newer and Node 22.19 or newer.

```sh
bun install     # also patches TypeScript and oxlint with the Effect language service
bun run check   # typecheck, lint, test, build, across every package, then check the packed packages
```

Effect's source, at the version this package pins, is vendored in `repos/effect` (a squashed
`git subtree`) so you and coding agents can read it. After bumping `effect`, run
`bun run sources:update`.

The rules for changing the code are in [AGENTS.md](./AGENTS.md). The tooling and the release process are in
[CONTRIBUTING.md](./CONTRIBUTING.md).

## License

MIT
