# effect-comfy

A [ComfyUI](https://github.com/comfyanonymous/ComfyUI) client built on [Effect](https://effect.website).

> Early days: the package is a placeholder while the client is built. Nothing is published yet.

## Packages

| Package        | Folder                                           | npm               |
| -------------- | ------------------------------------------------ | ----------------- |
| `effect-comfy` | [packages/effect-comfy](./packages/effect-comfy) | not published yet |

Usage is in the package's [README](./packages/effect-comfy/README.md).

## Development

Requires [Bun](https://bun.sh) 1.4.5 or newer and Node 22.19 or newer.

```sh
bun install     # also patches TypeScript and oxlint with the Effect language service
bun run check   # typecheck, lint, test, build, across every package
```

Effect's source, at the version this package pins, is vendored in `repos/effect` (a squashed
`git subtree`) so you and coding agents can read it. After bumping `effect`, run
`bun run sources:update`.

Conventions, tooling and the release process are in [AGENTS.md](./AGENTS.md).

## License

MIT
