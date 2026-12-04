/**
 * Stack-level tests for `alchemy.run.ts` (Release) and `alchemy.repo.ts`
 * (Repository) using `Alchemy.inMemoryState()`, `Alchemist.plan`/`apply`,
 * and deterministic in-process fake providers — zero network or disk state.
 */
import * as GitHub from "@alchemy.run/github"
import { assert, layer } from "@effect/vitest"
import * as Alchemy from "alchemy"
import * as Alchemist from "alchemy/Alchemist"
import * as Provider from "alchemy/Provider"
import * as RemovalPolicy from "alchemy/RemovalPolicy"
import { Array, Cause, ConfigProvider, Effect, Exit, FileSystem, Layer, Logger, Order, Ref } from "effect"
import { repositoryProgram } from "../alchemy.repo.ts"
import { PublishPackage, releaseProgram } from "../alchemy.run.ts"
import pkg from "../packages/effect-comfy/package.json" with { type: "json" }
import { PublishError } from "./publish.ts"

const expectedTag = `v${pkg.version}`

// Quiet Alchemist runtime layer with an isolated temp `.alchemy` directory
// so tests never touch the workspace's `.alchemy/` folder or spam stdout.
const isolatedContext = Layer.effect(
  Alchemy.AlchemyContext,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const dotAlchemy = yield* fs.makeTempDirectoryScoped({ prefix: "effect-comfy-alchemy-" })
    return { dotAlchemy, dev: false, adopt: false, updateStateStore: false }
  })
)

const testRuntimeLayer = Layer.mergeAll(Layer.provideMerge(isolatedContext, Alchemist.layer()), Logger.layer([]))

const isolatedSecrets = (env: Record<string, string>) => [
  ConfigProvider.layer(ConfigProvider.fromUnknown(env)),
  Alchemy.Secrets.ProcessEnv({ disabled: true })
]

const makeFakeReleaseProviders = (onCreate: (props: GitHub.ReleaseProps) => Effect.Effect<void>) =>
  Layer.effect(GitHub.Providers, Provider.collection([GitHub.Release])).pipe(
    Layer.provide(
      Provider.succeed(GitHub.Release, {
        reconcile: ({ news }) =>
          Effect.as(onCreate(news), {
            releaseId: 1,
            nodeId: "RE_1",
            tagName: news.tagName,
            targetCommitish: news.targetCommitish ?? "main",
            name: news.name ?? news.tagName,
            body: news.body ?? "",
            draft: news.draft ?? false,
            prerelease: news.prerelease ?? false,
            htmlUrl: `https://github.com/${news.owner}/${news.repository}/releases/tag/${news.tagName}`,
            uploadUrl: `https://uploads.github.com/repos/${news.owner}/${news.repository}/releases/1/assets`,
            createdAt: "2026-01-01T00:00:00Z",
            publishedAt: "2026-01-01T00:00:00Z"
          }),
        delete: () => Effect.void,
        read: ({ output }) => Effect.succeed(output)
      })
    )
  )

const makeFakeRepoProviders = (
  recorded: Ref.Ref<
    ReadonlyArray<
      | { readonly kind: "repository"; readonly props: GitHub.RepositoryProps }
      | { readonly kind: "ruleset"; readonly props: GitHub.RulesetProps }
      | { readonly kind: "environment"; readonly props: GitHub.EnvironmentProps }
    >
  >
) =>
  Layer.effect(GitHub.Providers, Provider.collection([GitHub.Repository, GitHub.Ruleset, GitHub.Environment])).pipe(
    Layer.provide(
      Layer.mergeAll(
        Provider.succeed(GitHub.Repository, {
          reconcile: ({ news }) =>
            Effect.as(
              Ref.update(recorded, (list) => Array.append(list, { kind: "repository" as const, props: news })),
              {
                repoId: 1,
                nodeId: "R_1",
                fullName: `${news.owner}/${news.name}`,
                htmlUrl: `https://github.com/${news.owner}/${news.name}`,
                gitUrl: `git://github.com/${news.owner}/${news.name}.git`,
                sshUrl: `git@github.com:${news.owner}/${news.name}.git`,
                cloneUrl: `https://github.com/${news.owner}/${news.name}.git`,
                defaultBranch: "main",
                createdAt: "2026-01-01T00:00:00Z",
                updatedAt: "2026-01-01T00:00:00Z"
              }
            ),
          delete: () => Effect.void,
          read: ({ output }) => Effect.succeed(output)
        }),
        Provider.succeed(GitHub.Ruleset, {
          reconcile: ({ news }) =>
            Effect.as(
              Ref.update(recorded, (list) => Array.append(list, { kind: "ruleset" as const, props: news })),
              {
                rulesetId: 10,
                nodeId: "RS_10",
                name: news.name,
                createdAt: "2026-01-01T00:00:00Z",
                updatedAt: "2026-01-01T00:00:00Z"
              }
            ),
          delete: () => Effect.void,
          read: ({ output }) => Effect.succeed(output)
        }),
        Provider.succeed(GitHub.Environment, {
          reconcile: ({ news }) =>
            Effect.as(
              Ref.update(recorded, (list) => Array.append(list, { kind: "environment" as const, props: news })),
              {
                environmentId: 20,
                nodeId: "ENV_20",
                name: news.name,
                htmlUrl: `https://github.com/${news.owner}/${news.repository}/deployments/activity_log?environment=${news.name}`,
                createdAt: "2026-01-01T00:00:00Z",
                updatedAt: "2026-01-01T00:00:00Z"
              }
            ),
          delete: () => Effect.void,
          read: ({ output }) => Effect.succeed(output)
        })
      )
    )
  )

layer(testRuntimeLayer)("Alchemy stacks", (it) => {
  it.effect(
    "Release stack publishes packages in dependency order before creating the GitHub Release, then noops on re-plan",
    () =>
      Effect.gen(function* () {
        const state = Alchemy.inMemoryState()
        const events = yield* Ref.make<ReadonlyArray<string>>([])
        const releaseProps = yield* Ref.make<GitHub.ReleaseProps | undefined>(undefined)

        const stack = Alchemy.Stack(
          "Release",
          {
            providers: makeFakeReleaseProviders((props) =>
              Effect.andThen(
                Ref.set(releaseProps, props),
                Ref.update(events, (list) => Array.append(list, `release:${props.tagName}`))
              )
            ),
            state,
            secrets: isolatedSecrets({})
          },
          Effect.provideService(releaseProgram, PublishPackage.Self, (input) =>
            Effect.as(
              Ref.update(events, (list) => Array.append(list, `publish:${input.name}@${input.version}`)),
              { name: input.name, version: input.version, status: "published" as const }
            )
          )
        )

        const firstPlan = yield* Alchemist.plan({ stack, operation: "deploy", stage: "test" })
        assert.strictEqual(firstPlan.summary.run, 2)
        assert.strictEqual(firstPlan.summary.create, 1)
        assert.isTrue(Alchemist.hasChanges(firstPlan))

        const output = yield* Alchemist.apply(firstPlan)
        assert.deepStrictEqual(output, {
          tag: expectedTag,
          url: `https://github.com/mannyc2/effect-comfy/releases/tag/${expectedTag}`
        })
        assert.deepStrictEqual(yield* Ref.get(events), [
          `publish:effect-comfy@${pkg.version}`,
          `publish:effect-comfy-cli@${pkg.version}`,
          `release:${expectedTag}`
        ])

        const created = yield* Ref.get(releaseProps)
        assert.isDefined(created)
        assert.strictEqual(created.owner, "mannyc2")
        assert.strictEqual(created.repository, "effect-comfy")
        assert.strictEqual(created.targetCommitish, "main")

        // Second plan against the same state sees identical Action inputs and resource props.
        const secondPlan = yield* Alchemist.plan({ stack, operation: "deploy", stage: "test" })
        assert.isFalse(Alchemist.hasChanges(secondPlan))
        assert.strictEqual(secondPlan.summary.noop, 3)
      }).pipe(Effect.scoped)
  )

  it.effect("Release stack stops downstream publishes and GitHub Release when an upstream package fails", () =>
    Effect.gen(function* () {
      const events = yield* Ref.make<ReadonlyArray<string>>([])

      const stack = Alchemy.Stack(
        "Release",
        {
          providers: makeFakeReleaseProviders((props) =>
            Ref.update(events, (list) => Array.append(list, `release:${props.tagName}`))
          ),
          state: Alchemy.inMemoryState(),
          secrets: isolatedSecrets({})
        },
        Effect.provideService(releaseProgram, PublishPackage.Self, (input) =>
          Effect.gen(function* () {
            yield* Ref.update(events, (list) => Array.append(list, `publish:${input.name}`))
            if (input.name === "effect-comfy") {
              return yield* new PublishError({ message: "simulated npm failure" })
            }
            return { name: input.name, version: input.version, status: "published" as const }
          })
        )
      )

      const plan = yield* Alchemist.plan({ stack, operation: "deploy", stage: "test" })
      const exit = yield* Effect.exit(Alchemist.apply(plan))
      assert.isTrue(Exit.isFailure(exit))
      assert.deepStrictEqual(yield* Ref.get(events), ["publish:effect-comfy"])
    }).pipe(Effect.scoped)
  )

  it.effect("Release stack reads owner, repository, and targetCommitish from GitHub.GitHubEnv in GitHub Actions", () =>
    Effect.gen(function* () {
      const releaseProps = yield* Ref.make<GitHub.ReleaseProps | undefined>(undefined)

      const stack = Alchemy.Stack(
        "Release",
        {
          providers: makeFakeReleaseProviders((props) => Ref.set(releaseProps, props)),
          state: Alchemy.inMemoryState(),
          secrets: isolatedSecrets({
            GITHUB_ACTIONS: "true",
            GITHUB_SHA: "deadbeef1234",
            GITHUB_REPOSITORY_OWNER: "fork-owner",
            GITHUB_REPOSITORY: "fork-owner/fork-comfy"
          })
        },
        Effect.provideService(releaseProgram, PublishPackage.Self, (input) =>
          Effect.succeed({ name: input.name, version: input.version, status: "skipped" as const })
        )
      )

      const plan = yield* Alchemist.plan({ stack, operation: "deploy", stage: "release" })
      const output = yield* Alchemist.apply(plan)
      assert.deepStrictEqual(output, {
        tag: expectedTag,
        url: `https://github.com/fork-owner/fork-comfy/releases/tag/${expectedTag}`
      })

      const created = yield* Ref.get(releaseProps)
      assert.isDefined(created)
      assert.strictEqual(created.owner, "fork-owner")
      assert.strictEqual(created.repository, "fork-comfy")
      assert.strictEqual(created.targetCommitish, "deadbeef1234")
    }).pipe(Effect.scoped)
  )

  it.effect("Repository stack provisions all three settings and refuses destruction via RemovalPolicy.protect()", () =>
    Effect.gen(function* () {
      const state = Alchemy.inMemoryState()
      const recorded = yield* Ref.make<
        ReadonlyArray<
          | { readonly kind: "repository"; readonly props: GitHub.RepositoryProps }
          | { readonly kind: "ruleset"; readonly props: GitHub.RulesetProps }
          | { readonly kind: "environment"; readonly props: GitHub.EnvironmentProps }
        >
      >([])

      const stack = Alchemy.Stack(
        "Repository",
        {
          providers: makeFakeRepoProviders(recorded),
          state,
          secrets: isolatedSecrets({})
        },
        repositoryProgram
      )

      const deployPlan = yield* Alchemist.plan({ stack, operation: "deploy", stage: "github" })
      assert.strictEqual(deployPlan.summary.create, 3)

      const output = yield* Alchemist.apply(deployPlan)
      assert.deepStrictEqual(output, {
        repository: "https://github.com/mannyc2/effect-comfy",
        environment: "https://github.com/mannyc2/effect-comfy/deployments/activity_log?environment=npm"
      })

      const applied = yield* Ref.get(recorded)
      assert.strictEqual(applied.length, 3)

      // Attempting to destroy the protected stage must fail at plan time before touching GitHub.
      const destroyExit = yield* Effect.exit(Alchemist.plan({ stack, operation: "destroy", stage: "github" }))
      assert.isTrue(Exit.isFailure(destroyExit))
      if (Exit.isFailure(destroyExit)) {
        const failure = Cause.squash(destroyExit.cause)
        assert.instanceOf(failure, RemovalPolicy.ProtectedResource)
        if (failure instanceof RemovalPolicy.ProtectedResource) {
          const protectedIds = Array.sort(
            Array.map(failure.resources, (item) => item.fqn),
            Order.String
          )
          assert.deepStrictEqual(protectedIds, ["default-branch", "npm", "repository"])
        }
      }
    }).pipe(Effect.scoped)
  )
})
