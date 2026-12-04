/**
 * Release stack, run by `.github/workflows/release.yml` (or `bun run release`).
 *
 * It releases what the package.json files hold now:
 *   1. publishes every workspace package that is not `private` to npm via a typed
 *      `PublishPackage` Alchemy `Action`, skipping a version npm already has so a
 *      release where only some packages changed version still succeeds. A package
 *      goes out only after the workspace packages it depends on, so a failed
 *      publish never leaves npm with a package whose dependency's version it lacks
 *   2. creates the GitHub Release (and its `v<version>` tag, from the `effect-comfy`
 *      package's version) once every publish succeeds
 *
 * Each package is packed with `bun pm pack`, which turns `workspace:*` dependencies
 * into the versions they point at, and the tarball goes out with `npm publish`, so
 * trusted publishing and the provenance set in each package's `publishConfig` still
 * apply (`scripts/publish.ts`).
 *
 * Bump the version in a normal PR first
 * (`npm version <patch|minor|major> --no-git-tag-version --workspace packages/effect-comfy --workspace apps/cli`).
 * npm auth uses trusted publishing (OIDC) from the workflow, so there is no npm token.
 * A package's first version is published by hand: npm only accepts a trusted publisher
 * for a package it has.
 */
import * as GitHub from "@alchemy.run/github"
import * as Alchemy from "alchemy"
import * as Output from "alchemy/Output"
import * as RemovalPolicy from "alchemy/RemovalPolicy"
import { Array, Effect, FileSystem, Option, Path, Record, Schema, String } from "effect"
import { ChildProcessSpawner } from "effect/process"
import workspace from "./package.json" with { type: "json" }
import pkg from "./packages/effect-comfy/package.json" with { type: "json" }
import { dependsOn, publishOrder, publishPackage } from "./scripts/publish.ts"

const defaultOwner = "mannyc2"
const defaultRepository = "effect-comfy"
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

export interface PublishPackageResult {
  readonly name: string
  readonly version: string
  readonly status: "published" | "skipped"
}

export interface PublishPackageInput {
  readonly name: string
  readonly version: string
  readonly directory: string
  readonly after: ReadonlyArray<PublishPackageResult>
}

export interface PublishPackage extends Alchemy.Action<"PublishPackage", PublishPackageInput, PublishPackageResult> {}

export const PublishPackage = Alchemy.Action<PublishPackage, PublishPackageInput, PublishPackageResult>()(
  "PublishPackage"
)

export const publishPackageLive = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const tarballs = path.resolve(".alchemy", "tarballs")
  return (input: PublishPackageInput) =>
    publishPackage({
      name: input.name,
      version: input.version,
      directory: path.resolve(input.directory),
      tarballs
    }).pipe(
      Effect.map((outcome): PublishPackageResult => ({
        name: outcome.name,
        version: outcome.version,
        status: outcome.status
      })),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)
    )
})

/** Every package the root `workspaces` globs reach that is not `private`, with its repo-relative folder. */
const publishedPackages = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const manifests = yield* Effect.forEach(workspace.workspaces, (pattern) => fs.glob(`${pattern}/package.json`))
  const packages = yield* Effect.forEach(Array.flatten(manifests), (file) =>
    Effect.map(
      Effect.flatMap(fs.readFileString(file), (text) => Schema.decodeEffect(PackageJson)(text)),
      (manifest) => ({ ...manifest, directory: path.dirname(file) })
    )
  )
  return Array.filter(packages, (manifest) => manifest.private !== true)
}).pipe(Effect.orDie)

export const releaseProgram = Effect.gen(function* () {
  const githubEnv = yield* GitHub.GitHubEnv
  const owner = githubEnv?.owner ?? defaultOwner
  const repository = githubEnv?.repository ?? defaultRepository
  const targetCommitish = githubEnv?.sha ?? "main"

  const packages = yield* publishedPackages
  const names = Array.map(packages, (manifest) => manifest.name)
  const ordered = yield* Option.match(publishOrder(packages), {
    onNone: () => Effect.die(`The published packages depend on each other in a cycle: ${Array.join(names, ", ")}`),
    onSome: (order) => Effect.succeed(order)
  })

  // Alchemy runs every node at once unless one reads another's output,
  // so each publish passes the outputs of the packages it depends on via `after`,
  // and does not run when one of them failed.
  const publishes = yield* Effect.reduce(
    ordered,
    () => Record.empty<string, Output.Output<PublishPackageResult>>(),
    (done, manifest) => {
      const upstream = Array.getSomes(Array.map(dependsOn(manifest, names), (name) => Record.get(done, name)))
      return Effect.map(
        PublishPackage(`npm-publish-${manifest.name}`, {
          name: manifest.name,
          version: manifest.version,
          directory: manifest.directory,
          after: Array.isReadonlyArrayNonEmpty(upstream) ? Output.all(...upstream) : []
        }),
        (publish) => Record.set(done, manifest.name, publish)
      )
    }
  )

  const release = yield* GitHub.Release("github-release", {
    owner,
    repository,
    tagName: tag,
    name: Output.map(Output.all(...Record.values(publishes)), () => tag),
    targetCommitish,
    generateReleaseNotes: true,
    prerelease: String.includes("-")(pkg.version)
  }).pipe(RemovalPolicy.retain())

  return { tag: release.tagName, url: release.htmlUrl }
})

export default Alchemy.Stack(
  "Release",
  {
    providers: GitHub.providers(),
    state: Alchemy.localState()
  },
  Effect.provideServiceEffect(releaseProgram, PublishPackage.Self, publishPackageLive)
)
