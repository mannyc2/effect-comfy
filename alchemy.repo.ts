/**
 * Repository settings stack: the GitHub settings the release depends on, kept in code.
 *
 *   1. the repository deletes a pull request's branch once it merges
 *   2. a ruleset on the default branch requires CI's `check` job and blocks force pushes and deletion
 *   3. the `npm` environment that `.github/workflows/release.yml` runs in waits for an approval from
 *      the owner and only accepts runs from `main`
 *
 * The owner runs it from their own machine, not from CI: a workflow's `GITHUB_TOKEN` cannot change
 * repository settings. Preview with `bun run repo:plan`, apply with `bun run repo:deploy`, each with
 * `GITHUB_TOKEN` set to a token that has admin rights on the repository (`gh auth token` works).
 * State lives in the git-ignored `.alchemy/` folder; a fresh checkout adopts the existing settings.
 */
import * as GitHub from "@alchemy.run/github"
import * as Alchemy from "alchemy"
import * as RemovalPolicy from "alchemy/RemovalPolicy"
import { Effect } from "effect"

const owner = "mannyc2"
const repository = "effect-comfy"

/** The check run that CI's `check` job reports, from `.github/workflows/ci.yml`. */
const ciCheck = "check"

/** GitHub Actions' app id, so only a check run from Actions satisfies the rule. */
const githubActionsAppId = 15368

export default Alchemy.Stack(
  "Repository",
  {
    providers: GitHub.providers(),
    state: Alchemy.localState()
  },
  Effect.gen(function* () {
    const repo = yield* GitHub.Repository("repository", {
      owner,
      name: repository,
      deleteBranchOnMerge: true
    })

    yield* GitHub.Ruleset("default-branch", {
      owner,
      repository,
      name: "Protect the default branch",
      target: "branch",
      conditions: { include: ["~DEFAULT_BRANCH"] },
      requiredStatusChecks: {
        checks: [{ context: ciCheck, integrationId: githubActionsAppId }]
      },
      nonFastForward: true,
      deletion: true
    })

    const npm = yield* GitHub.Environment("npm", {
      owner,
      repository,
      name: "npm",
      reviewers: { users: [owner] },
      // The owner both starts the release and approves it, so self-review stays allowed.
      preventSelfReview: false,
      deploymentBranchPolicy: { customBranchPolicies: ["main"] }
    }).pipe(RemovalPolicy.retain())

    return { repository: repo.htmlUrl, environment: npm.htmlUrl }
  })
)
