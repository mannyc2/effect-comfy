# repos

Upstream source vendored with `git subtree` (squashed), as read-only reference for humans and
coding agents. It is committed, so it is there right after cloning. It is excluded from typecheck,
lint, format, tests and the published package.

| Path     | Upstream                              | Ref                                       |
| -------- | ------------------------------------- | ----------------------------------------- |
| `effect` | <https://github.com/Effect-TS/effect> | `effect@<version pinned in package.json>` |

Start with `effect/LLMS.md`. After bumping `effect` in package.json, run `bun run sources:update`.
