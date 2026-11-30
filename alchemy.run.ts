/**
 * Release stack, run by `.github/workflows/release.yml` (or `bun run release`).
 *
 * It releases what the package.json files hold now:
 *   1. publishes every workspace package that is not `private` to npm, skipping a version npm
 *      already has, so a release where only some packages changed version still succeeds
 *   2. creates the GitHub Release (and its `v<version>` tag, from the `effect-comfy` package's
 *      version) once every publish succeeds
 *
 * Each package is packed with `bun pm pack`, which turns `workspace:*` dependencies into the
 * versions they point at, and the tarball goes out with `npm publish`, so trusted publishing and
 * the provenance set in each package's `publishConfig` still apply.
 *
 * Bump the version in a normal PR first
 * (`npm version <patch|minor|major> --no-git-tag-version --workspace packages/effect-comfy --workspace apps/cli`).
 * npm auth uses trusted publishing (OIDC) from the workflow, so there is no npm token. A package's
 * first version is published by hand: npm only accepts a trusted publisher for a package it has.
 */
import * as GitHub from "@alchemy.run/github"
import * as Alchemy from "alchemy"
import * as Command from "alchemy/Command"
import * as Output from "alchemy/Output"
import * as RemovalPolicy from "alchemy/RemovalPolicy"
import { Array, Config, Effect, FileSystem, Layer, Path, Schema, String } from "effect"
import workspace from "./package.json" with { type: "json" }
import pkg from "./packages/effect-comfy/package.json" with { type: "json" }

const owner = "mannyc2"
const repository = "effect-comfy"
const tag = `v${pkg.version}`

const PackageJson = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.String,
    version: Schema.String,
    private: Schema.optional(Schema.Boolean)
  })
)

/** Every package the root `workspaces` globs reach that is not `private`, with its folder. */
const publishedPackages = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const manifests = yield* Effect.forEach(workspace.workspaces, (pattern) => fs.glob(`${pattern}/package.json`))
  const packages = yield* Effect.forEach(Array.flatten(manifests), (file) =>
    Effect.map(
      Effect.flatMap(fs.readFileString(file), (text) => Schema.decodeEffect(PackageJson)(text)),
      (manifest) => ({ ...manifest, directory: path.resolve(path.dirname(file)) })
    )
  )
  return Array.filter(packages, (manifest) => manifest.private !== true)
}).pipe(Effect.orDie)

/** Publishes one package unless npm already has its version. */
const publishCommand = (manifest: { readonly name: string; readonly version: string }, tarballs: string) => {
  const spec = `${manifest.name}@${manifest.version}`
  return Array.join(
    [
      `if [ "$(npm view ${spec} version 2>/dev/null)" = "${manifest.version}" ]; then`,
      `  echo "${spec} is already on npm, skipped"`,
      "else",
      `  npm publish "$(bun pm pack --quiet --destination '${tarballs}')"`,
      "fi"
    ],
    "\n"
  )
}

export default Alchemy.Stack(
  "Release",
  {
    providers: Layer.mergeAll(Command.providers(), GitHub.providers()),
    state: Alchemy.localState()
  },
  Effect.gen(function* () {
    const path = yield* Path.Path
    const tarballs = path.resolve(".alchemy", "tarballs")

    const publishes = yield* Effect.forEach(yield* publishedPackages, (manifest) =>
      Command.Exec(`npm-publish-${manifest.name}`, {
        command: publishCommand(manifest, tarballs),
        cwd: manifest.directory,
        shell: true,
        memo: false
      })
    )

    const release = yield* GitHub.Release("github-release", {
      owner,
      repository,
      tagName: tag,
      name: Output.map(Output.all(...Array.map(publishes, (publish) => publish.hash)), () => tag),
      targetCommitish: yield* Config.String("GITHUB_SHA").pipe(Config.withDefault("main")),
      generateReleaseNotes: true,
      prerelease: String.includes("-")(pkg.version)
    }).pipe(RemovalPolicy.retain())

    return { tag: release.tagName, url: release.htmlUrl }
  })
)
