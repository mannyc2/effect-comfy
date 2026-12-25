/**
 * Documentation site stack: builds `apps/docs` and serves it from Cloudflare as static files, with no
 * code at the edge. Nothing deploys it yet but a person: `bunx alchemy deploy alchemy.docs.ts --stage <stage>`.
 *
 * Each stage is a site of its own:
 *   - `prod` is the one to link to, and the only one that search engines may list. Deploy it from a
 *     release, so that it describes the version npm has.
 *   - `next` is for what `main` holds.
 *   - `pr-<number>` is for a pull request's preview. Deployed by a workflow of that pull request, it says
 *     its address in a comment there. `alchemy destroy` takes it away again.
 */
import * as Cloudflare from "@alchemy.run/cloudflare"
import * as GitHub from "@alchemy.run/github"
import * as Alchemy from "alchemy"
import * as Output from "alchemy/Output"
import { Effect, Layer, String } from "effect"

/** Where `prod` lives, in a zone that the Cloudflare account has. Without one it is on `workers.dev`. */
const domain: string | undefined = undefined

// Names under `/assets` have a hash of their content, so what they hold never changes.
const cached = `/assets/*
  Cache-Control: public, max-age=31556952, immutable
`
const unlisted = `/*
  X-Robots-Tag: noindex
`

export default Alchemy.Stack(
  "Docs",
  {
    providers: Layer.mergeAll(Cloudflare.providers(), GitHub.providers()),
    state: Cloudflare.state()
  },
  Effect.gen(function* () {
    const { stage } = yield* Alchemy.Stack
    const site = yield* Cloudflare.Website.EffectUI("Site", {
      rootDir: "apps/docs",
      // The scripts that write the site's data read the library and the CLI. Vite's build, by which Alchemy
      // finds the workspaces to look for changes in, doesn't see them do it.
      memo: { workspaces: [{ cwd: "../../packages/effect-comfy" }, { cwd: "../cli" }] },
      assets: { notFoundHandling: "404-page", headers: stage === "prod" ? cached : cached + unlisted },
      ...(stage === "prod" && domain !== undefined && { domain })
    })

    const github = yield* GitHub.GitHubEnv
    if (github?.pr !== undefined) {
      yield* GitHub.Comment("preview", {
        owner: github.owner,
        repository: github.repository,
        issueNumber: github.pr,
        body: Output.interpolate`The docs of this pull request: ${site.url} (from ${String.slice(github.sha, 0, 7)})`
      })
    }

    return { url: site.url }
  })
)
