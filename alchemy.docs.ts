/**
 * Documentation site stack: builds `apps/docs` and serves it from Cloudflare as static files, with no
 * code at the edge.
 *
 * Each stage is a site of its own:
 *   - `prod` is the one to link to. A release deploys it, so it describes the version npm has.
 *   - `next` is what `main` holds.
 *   - `pr-<number>` is a pull request's preview. Its address goes in a comment there, and closing the
 *     pull request destroys it.
 */
import * as Cloudflare from "@alchemy.run/cloudflare"
import * as GitHub from "@alchemy.run/github"
import * as Alchemy from "alchemy"
import * as Output from "alchemy/Output"
import { Effect, Layer, String } from "effect"

/** Where `prod` lives, in a zone that the Cloudflare account has. Without one it is on `workers.dev`. */
const domain: string | undefined = undefined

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
      // The site's data comes from the library's code, which the site itself never imports.
      memo: { workspaces: [{ cwd: "../../packages/effect-comfy" }] },
      assets: { notFoundHandling: "404-page" },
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
