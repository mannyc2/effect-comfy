# .agent_sources

Read-only clones of upstream source, created by `bun run sources`
(`scripts/setup-sources.sh`). Everything here except this file is gitignored
and excluded from typecheck, lint, format and tests.

| Path | Ref |
| --- | --- |
| `github.com/Effect-TS/effect` | `effect@<version pinned in package.json>` |

Read Effect's own guide for agents first:
`github.com/Effect-TS/effect/packages/effect/AGENTS.md` (also shipped in
`node_modules/effect/AGENTS.md`).
