/** `comfy models`: the server's model names in a file that git must not take, since they say what someone has. */
import { assert, layer } from "@effect/vitest"
import { Effect, FileSystem, Path } from "effect"
import { CliError } from "effect/cli"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { RpcCli } from "effect-comfy/cli"
import { Samples } from "effect-comfy/testing"
import { environment } from "../src/internal/gitIgnore.ts"
import { comfy, folderOf, layerWith, nowhere, refused } from "./comfy.ts"

// The tests run in this repo's commit hook too, whose variables would have git work on this repo instead.
const gitIn = (cwd: string, ...args: ReadonlyArray<string>) =>
  Effect.flatMap(ChildProcessSpawner.ChildProcessSpawner, (spawner) =>
    spawner.string(
      ChildProcess.make("git", args, { cwd, env: environment, extendEnv: true, forceKillAfter: "1 second" })
    )
  )

// These files in a new git repository.
const repository = Effect.fnUntraced(function* (files: Readonly<Record<string, unknown>>) {
  const path = yield* Path.Path
  const at = yield* folderOf(files)
  const root = path.dirname(at("any"))
  yield* gitIn(root, "init", "--quiet")
  return { at, git: (...args: ReadonlyArray<string>) => gitIn(root, ...args) }
})

layer(layerWith({}), { buildPerTest: true })("comfy models", (it) => {
  it.effect("writes the names, from the server or a saved node list, and has git ignore the file", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { at, git } = yield* repository({ "object_info.json": Samples.objectInfo })
      const out = at("src/models.d.ts")
      const wrote = `wrote the model names of 1 node classes to ${out}`
      assert.deepStrictEqual((yield* comfy(["models", "--out", out])).err, [
        `added models.d.ts to ${at("src/.gitignore")}, to keep the names out of git`,
        wrote
      ])
      const source = yield* fs.readFileString(out)
      assert.include(source, '| "sd_xl_base_1.0.safetensors"')
      assert.strictEqual(yield* fs.readFileString(at("src/.gitignore")), "/models.d.ts\n")
      assert.strictEqual(yield* git("status", "--porcelain", "--untracked-files=all", "src"), "?? src/.gitignore\n")

      // Git ignores it by now.
      const again = yield* comfy(["models", "--out", out, "--object-info", at("object_info.json")], nowhere)
      assert.deepStrictEqual(again.err, [wrote])
      assert.strictEqual(yield* fs.readFileString(out), source)
      assert.strictEqual(yield* fs.readFileString(at("src/.gitignore")), "/models.d.ts\n")
    })
  )

  it.effect("adds to a .gitignore that is there, also before there is a repository, and once", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const at = yield* folderOf({ ".gitignore": "node_modules\nlocal", "object_info.json": {} })
      const args = ["models", "--out", at("models.d.ts"), "--object-info", at("object_info.json")]
      yield* comfy(args, nowhere)
      assert.deepStrictEqual((yield* comfy(args, nowhere)).err, [
        `wrote ${at("models.d.ts")}, which has no names: the server lists no model files`
      ])
      assert.strictEqual(yield* fs.readFileString(at(".gitignore")), "node_modules\nlocal\n/models.d.ts\n")
    })
  )

  it.effect("adds nothing where another .gitignore has the file ignored", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { at } = yield* repository({ ".gitignore": "local\n" })
      yield* comfy(["models", "--out", at("local/models.d.ts")])
      assert.isTrue(yield* fs.exists(at("local/models.d.ts")))
      assert.isFalse(yield* fs.exists(at("local/.gitignore")))
      assert.strictEqual(yield* fs.readFileString(at(".gitignore")), "local\n")
    })
  )

  it.effect("refuses to write over a file that git tracks", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { at, git } = yield* repository({ "models.d.ts": "export {}\n" })
      yield* git("add", "models.d.ts")
      const { err, error } = yield* refused(["models", "--out", at("models.d.ts")])
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      assert.include(err[0], `git tracks ${at("models.d.ts")}`)
      assert.strictEqual(yield* fs.readFileString(at("models.d.ts")), "export {}\n")
      assert.isFalse(yield* fs.exists(at(".gitignore")))
    })
  )

  it.effect("refuses to write a file that a build would compile", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const at = yield* folderOf({})
      const { error } = yield* refused(["models", "--out", at("models.ts")])
      assert.instanceOf(error, CliError.ShowHelp)
      assert.isFalse(yield* fs.exists(at("models.ts")))
    })
  )
})
