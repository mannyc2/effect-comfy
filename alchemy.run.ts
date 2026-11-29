/**
 * Release stack, run by `.github/workflows/release.yml` (or `bun run release`).
 *
 * It releases whatever version is in package.json:
 *   1. publishes the built package to npm, skipping a version npm already has
 *   2. creates the GitHub Release (and its `v<version>` tag) once that succeeds
 *
 * Bump the version in a normal PR first (`npm version <patch|minor|major> --no-git-tag-version`).
 * npm auth uses trusted publishing (OIDC) from the workflow, so there is no npm token.
 */
import * as GitHub from "@alchemy.run/github"
import * as Alchemy from "alchemy"
import * as Command from "alchemy/Command"
import * as Output from "alchemy/Output"
import * as RemovalPolicy from "alchemy/RemovalPolicy"
import { Config, Effect, Layer, String } from "effect"
import pkg from "./package.json" with { type: "json" }

const owner = "mannyc2"
const repository = "effect-comfy"
const tag = `v${pkg.version}`

export default Alchemy.Stack(
  "Release",
  {
    providers: Layer.mergeAll(Command.providers(), GitHub.providers()),
    state: Alchemy.localState()
  },
  Effect.gen(function* () {
    const publish = yield* Command.Exec("npm-publish", {
      command: `npm view ${pkg.name}@${pkg.version} version >/dev/null 2>&1 || npm publish`,
      shell: true,
      memo: false
    })

    const release = yield* GitHub.Release("github-release", {
      owner,
      repository,
      tagName: tag,
      name: Output.map(publish.hash, () => tag),
      targetCommitish: yield* Config.String("GITHUB_SHA").pipe(Config.withDefault("main")),
      generateReleaseNotes: true,
      prerelease: String.includes("-")(pkg.version)
    }).pipe(RemovalPolicy.retain())

    return { tag: release.tagName, url: release.htmlUrl }
  })
)
