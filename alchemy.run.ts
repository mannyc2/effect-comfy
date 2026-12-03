/**
 * Release stack, run by `.github/workflows/release.yml` (or `bun run release`).
 *
 * It releases what the package.json files hold now:
 *   1. publishes every workspace package that is not `private` to npm, skipping a version npm
 *      already has, so a release where only some packages changed version still succeeds. A
 *      package goes out only after the workspace packages it depends on, so a failed publish
 *      never leaves npm with a package whose dependency's version it lacks
 *   2. creates the GitHub Release (and its `v<version>` tag, from the `effect-comfy` package's
 *      version) once every publish succeeds
 *
 * Each package is packed with `bun pm pack`, which turns `workspace:*` dependencies into the
 * versions they point at, and the tarball goes out with `npm publish`, so trusted publishing and
 * the provenance set in each package's `publishConfig` still apply (`scripts/publish.ts`).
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
import { Array, Config, Effect, FileSystem, Layer, Option, Path, Record, Schema, String } from "effect"
import workspace from "./package.json" with { type: "json" }
import pkg from "./packages/effect-comfy/package.json" with { type: "json" }
import { dependsOn, publishOrder, publishScript } from "./scripts/publish.ts"

const owner = "mannyc2"
const repository = "effect-comfy"
const tag = `v${pkg.version}`

const Dependencies = Schema.optional(Schema.Record(Schema.String, Schema.String))

const PackageJson = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.String,
    version: Schema.String,
    private: Schema.optional(Schema.Boolean),
    dependencies: Dependencies,
    peerDependencies: Dependencies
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

export default Alchemy.Stack(
  "Release",
  {
    providers: Layer.mergeAll(Command.providers(), GitHub.providers()),
    state: Alchemy.localState()
  },
  Effect.gen(function* () {
    const path = yield* Path.Path
    const tarballs = path.resolve(".alchemy", "tarballs")
    const packages = yield* publishedPackages
    const names = Array.map(packages, (manifest) => manifest.name)
    const ordered = yield* Option.match(publishOrder(packages), {
      onNone: () => Effect.die(`The published packages depend on each other in a cycle: ${Array.join(names, ", ")}`),
      onSome: (order) => Effect.succeed(order)
    })

    // Alchemy runs every resource at once unless one reads another's output,
    // so each publish reads those of the packages it depends on, and does not
    // run when one of them failed.
    const publishes = yield* Effect.reduce(
      ordered,
      () => Record.empty<string, Output.Output<unknown>>(),
      (done, manifest) => {
        const upstream = Array.getSomes(Array.map(dependsOn(manifest, names), (name) => Record.get(done, name)))
        return Effect.map(
          Command.Exec(`npm-publish-${manifest.name}`, {
            command: Array.isReadonlyArrayNonEmpty(upstream)
              ? Output.map(Output.all(...upstream), () => publishScript)
              : publishScript,
            cwd: manifest.directory,
            env: { PACKAGE: manifest.name, VERSION: manifest.version, TARBALLS: tarballs },
            shell: true,
            memo: false
          }),
          (publish) => Record.set(done, manifest.name, publish.hash)
        )
      }
    )

    const release = yield* GitHub.Release("github-release", {
      owner,
      repository,
      tagName: tag,
      name: Output.map(Output.all(...Record.values(publishes)), () => tag),
      targetCommitish: yield* Config.String("GITHUB_SHA").pipe(Config.withDefault("main")),
      generateReleaseNotes: true,
      prerelease: String.includes("-")(pkg.version)
    }).pipe(RemovalPolicy.retain())

    return { tag: release.tagName, url: release.htmlUrl }
  })
)
