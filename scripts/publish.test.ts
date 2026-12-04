/**
 * The release's publishing: the order of the packages, and `publishPackage`,
 * run with `npm` and `bun` replaced by scripts that note how they were called.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, describe, it, layer } from "@effect/vitest"
import { isUserFacing } from "alchemy/UserFacingError"
import { Array, Config, Effect, FileSystem, Option, Path, Result, String } from "effect"
import { publishOrder, publishPackage, PublishError } from "./publish.ts"

describe("publishOrder", () => {
  const library = { name: "effect-comfy", peerDependencies: { effect: "^4.2.0" } }
  const cli = { name: "effect-comfy-cli", dependencies: { effect: "4.2.0", "effect-comfy": "workspace:*" } }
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
// for an unpublished version); npm's `publish` exits 1 when `$NPM_PUBLISH` is
// "fails"; bun's `pm pack` fails, prints text that names no file, or packs
// `$TARBALLS/package.tgz` and prints its path, as `$BUN_PACK` says.
const npmStub = `#!/bin/sh
echo "npm $*" >> "$CALLS"
if [ "$1" = view ]; then
  if [ -n "$NPM_HAS" ]; then
    printf '%s' "$NPM_HAS"
  else
    exit 1
  fi
fi
if [ "$1" = publish ] && [ "$NPM_PUBLISH" = fails ]; then
  echo "E403 forbidden" >&2
  exit 1
fi
`

const bunStub = `#!/bin/sh
echo "bun $*" >> "$CALLS"
case "$BUN_PACK" in
  fails) echo "pack failed" >&2; exit 1 ;;
  text) echo "packed 3 files" ;;
  *) mkdir -p "$TARBALLS" && touch "$TARBALLS/package.tgz" && echo "$TARBALLS/package.tgz" ;;
esac
`

// Runs `publishPackage` for effect-comfy@1.2.3: its Result outcome, and the
// calls of npm and bun, with the temporary folder written as `<dir>`.
const publish = Effect.fnUntraced(function* (
  npmHas: string,
  bunPack: "fails" | "text" | "packs",
  npmPublish: "ok" | "fails" = "ok"
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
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
  const tarballs = path.join(dir, "tarballs")
  yield* fs.writeFileString(calls, "")
  const outcome = yield* Effect.result(
    publishPackage({
      name: "effect-comfy",
      version: "1.2.3",
      directory: dir,
      tarballs,
      env: {
        PATH: `${dir}:${yield* Config.String("PATH")}`,
        TARBALLS: tarballs,
        CALLS: calls,
        NPM_HAS: npmHas,
        BUN_PACK: bunPack,
        NPM_PUBLISH: npmPublish
      }
    })
  )
  const called = Array.filter(
    String.split(String.replaceAll(dir, "<dir>")(yield* fs.readFileString(calls)), "\n"),
    (line) => line !== ""
  )
  return { outcome, called }
})

const view = "npm view effect-comfy@1.2.3 version"
const pack = "bun pm pack --quiet --destination <dir>/tarballs"

layer(NodeServices.layer)("publishPackage", (script) => {
  script.effect("publishes the tarball bun pm pack printed", () =>
    Effect.gen(function* () {
      const { outcome, called } = yield* publish("", "packs")
      assert.isTrue(Result.isSuccess(outcome))
      if (Result.isSuccess(outcome)) {
        assert.strictEqual(outcome.success.status, "published")
        assert.strictEqual(outcome.success.name, "effect-comfy")
        assert.strictEqual(outcome.success.version, "1.2.3")
      }
      assert.deepStrictEqual(called, [view, pack, "npm publish <dir>/tarballs/package.tgz"])
    }).pipe(Effect.scoped)
  )

  script.effect("skips a version npm has", () =>
    Effect.gen(function* () {
      const { outcome, called } = yield* publish("1.2.3", "packs")
      assert.deepStrictEqual(outcome, Result.succeed({ name: "effect-comfy", version: "1.2.3", status: "skipped" }))
      assert.deepStrictEqual(called, [view])
    }).pipe(Effect.scoped)
  )

  script.effect("fails with a user-facing error, publishing nothing, when bun pm pack fails or prints no tarball", () =>
    Effect.gen(function* () {
      for (const bunPack of ["fails", "text"] as const) {
        const { outcome, called } = yield* publish("", bunPack)
        assert.isTrue(Result.isFailure(outcome))
        if (Result.isFailure(outcome)) {
          assert.instanceOf(outcome.failure, PublishError)
          assert.isTrue(isUserFacing(outcome.failure))
        }
        assert.deepStrictEqual(called, [view, pack])
      }
    }).pipe(Effect.scoped)
  )

  script.effect("fails with a user-facing error when npm publish exits non-zero", () =>
    Effect.gen(function* () {
      const { outcome, called } = yield* publish("", "packs", "fails")
      assert.isTrue(Result.isFailure(outcome))
      if (Result.isFailure(outcome)) {
        assert.instanceOf(outcome.failure, PublishError)
        assert.isTrue(isUserFacing(outcome.failure))
        assert.include(outcome.failure.message, "E403 forbidden")
      }
      assert.deepStrictEqual(called, [view, pack, "npm publish <dir>/tarballs/package.tgz"])
    }).pipe(Effect.scoped)
  )
})
