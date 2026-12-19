/**
 * Repository settings stack: the GitHub settings the release depends on, kept in code.
 *
 *   1. the repository deletes a pull request's branch once it merges
 *   2. a ruleset on the default branch requires CI's `check` and `node-22` jobs and blocks force pushes
 *      and deletion
 *   3. the `npm` environment that `.github/workflows/release.yml` runs in waits for an approval from
 *      the owner and only accepts runs from `main`
 *
 * Every resource is guarded with `RemovalPolicy.protect()`, so an accidental removal, replacement,
 * or `alchemy destroy` fails at plan time before touching GitHub.
 *
 * The owner runs it from their own machine, not from CI: a workflow's `GITHUB_TOKEN` cannot change
 * repository settings. Preview with `bun run repo:plan`, check for UI drift with `bun run repo:drift`,
 * and apply with `bun run repo:deploy`, each with `GITHUB_TOKEN` set to a token that has admin rights
 * on the repository (`gh auth token` works). State lives in the git-ignored `.alchemy/` folder; a
 * fresh checkout adopts the existing settings.
 */
import * as GitHub from "@alchemy.run/github"
import * as Alchemy from "alchemy"
import * as RemovalPolicy from "alchemy/RemovalPolicy"
import { Array, Effect } from "effect"

const owner = "mannyc2"
const repository = "effect-comfy"

/**
 * The check runs CI's jobs report, from `.github/workflows/ci.yml`: `check` is the gate on Node 24,
 * `node-22` the tests and packed packages on the oldest Node the packages support.
 */
const ciChecks = ["check", "node-22"]

/** GitHub Actions' app id, so only a check run from Actions satisfies the rule. */
const githubActionsAppId = 15368

export const repositoryProgram = Effect.gen(function* () {
  const repo = yield* GitHub.Repository("repository", {
    owner,
    name: repository,
    deleteBranchOnMerge: true
  }).pipe(RemovalPolicy.protect())

  yield* GitHub.Ruleset("default-branch", {
    owner,
    repository,
    name: "Protect the default branch",
    target: "branch",
    conditions: { include: ["~DEFAULT_BRANCH"] },
    requiredStatusChecks: {
      checks: Array.map(ciChecks, (context) => ({ context, integrationId: githubActionsAppId }))
    },
    nonFastForward: true,
    deletion: true
  }).pipe(RemovalPolicy.protect())

  const npm = yield* GitHub.Environment("npm", {
    owner,
    repository,
    name: "npm",
    reviewers: { users: [owner] },
    // The owner both starts the release and approves it, so self-review stays allowed.
    preventSelfReview: false,
    deploymentBranchPolicy: { customBranchPolicies: ["main"] }
  }).pipe(RemovalPolicy.protect())

  return { repository: repo.htmlUrl, environment: npm.htmlUrl }
})

export default Alchemy.Stack(
  "Repository",
  {
    providers: GitHub.providers(),
    state: Alchemy.localState()
  },
  repositoryProgram
)
