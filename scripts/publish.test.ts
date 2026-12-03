/**
 * The release's publishing: the order of the packages, and the script that
 * publishes each, run with `npm` and `bun` replaced by scripts that note how
 * they were called.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, describe, it, layer } from "@effect/vitest"
import { Array, Config, Effect, FileSystem, Option, Path, String } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { publishOrder, publishScript } from "./publish.ts"

describe("publishOrder", () => {
  const library = { name: "effect-comfy", peerDependencies: { effect: "^4.1.7" } }
  const cli = { name: "effect-comfy-cli", dependencies: { effect: "4.1.7", "effect-comfy": "workspace:*" } }
  const mcp = { name: "mcp", peerDependencies: { "effect-comfy-cli": "workspace:*" } }

  it("puts each package after those it depends on, as a dependency or a peer", () => {
    assert.deepStrictEqual(publishOrder([cli, library]), Option.some([library, cli]))
    assert.deepStrictEqual(publishOrder([mcp, cli, library]), Option.some([library, cli, mcp]))
    assert.deepStrictEqual(publishOrder([library, cli]), Option.some([library, cli]))
  })

  it("has no order for packages that depend on each other", () => {
    const loop = { name: "effect-comfy", dependencies: { "effect-comfy-cli": "workspace:*" } }
    assert.isTrue(Option.isNone(publishOrder([cli, loop])))
  })
})

// Each stub notes its arguments in `$CALLS`. npm's `view` prints `$NPM_HAS`,
// the version npm has, or exits 1 when it is empty (matching `npm view` E404
// for an unpublished version); bun's `pm pack` fails, prints text that names
// no file, or packs `$TARBALLS/package.tgz` and prints its path, as
// `$BUN_PACK` says.
const npmStub = `#!/bin/sh
echo "npm $*" >> "$CALLS"
if [ "$1" = view ]; then
  if [ -n "$NPM_HAS" ]; then
    printf '%s' "$NPM_HAS"
  else
    exit 1
  fi
fi
`

const bunStub = `#!/bin/sh
echo "bun $*" >> "$CALLS"
case "$BUN_PACK" in
  fails) exit 1 ;;
  text) echo "packed 3 files" ;;
  *) mkdir -p "$TARBALLS" && touch "$TARBALLS/package.tgz" && echo "$TARBALLS/package.tgz" ;;
esac
`

// Runs the script for effect-comfy@1.2.3: its exit code, and the calls of
// npm and bun, with the temporary folder written as `<dir>`.
const publish = Effect.fnUntraced(function* (npmHas: string, bunPack: "fails" | "text" | "packs") {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "effect-comfy-publish-" })
  yield* Effect.forEach(
    [
      ["npm", npmStub],
      ["bun", bunStub]
    ] as const,
    ([name, stub]) =>
      Effect.andThen(fs.writeFileString(path.join(dir, name), stub), fs.chmod(path.join(dir, name), 0o755)),
    { discard: true }
  )
  const calls = path.join(dir, "calls")
  yield* fs.writeFileString(calls, "")
  const code = yield* spawner.exitCode(
    ChildProcess.make("/bin/sh", ["-c", publishScript], {
      cwd: dir,
      extendEnv: true,
      env: {
        PATH: `${dir}:${yield* Config.String("PATH")}`,
        PACKAGE: "effect-comfy",
        VERSION: "1.2.3",
        TARBALLS: path.join(dir, "tarballs"),
        CALLS: calls,
        NPM_HAS: npmHas,
        BUN_PACK: bunPack
      }
    })
  )
  const called = Array.filter(
    String.split(String.replaceAll(dir, "<dir>")(yield* fs.readFileString(calls)), "\n"),
    (line) => line !== ""
  )
  return { code, called }
})

const view = "npm view effect-comfy@1.2.3 version"
const pack = "bun pm pack --quiet --destination <dir>/tarballs"

layer(NodeServices.layer)("publishScript", (script) => {
  script.effect("publishes the tarball bun pm pack printed", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* publish("", "packs"), {
        code: ChildProcessSpawner.ExitCode(0),
        called: [view, pack, "npm publish <dir>/tarballs/package.tgz"]
      })
    }).pipe(Effect.scoped)
  )

  script.effect("skips a version npm has", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* publish("1.2.3", "packs"), {
        code: ChildProcessSpawner.ExitCode(0),
        called: [view]
      })
    }).pipe(Effect.scoped)
  )

  script.effect("fails, publishing nothing, when bun pm pack fails or prints no tarball", () =>
    Effect.gen(function* () {
      const outcomes = yield* Effect.forEach(["fails", "text"] as const, (bunPack) =>
        Effect.map(publish("", bunPack), ({ code, called }) => ({
          failed: code !== ChildProcessSpawner.ExitCode(0),
          called
        }))
      )
      assert.deepStrictEqual(outcomes, [
        { failed: true, called: [view, pack] },
        { failed: true, called: [view, pack] }
      ])
    }).pipe(Effect.scoped)
  )
})
