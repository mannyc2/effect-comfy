/** The first thing on the site: a workflow as code and as a graph, with a prompt to change and a run to watch. */
import { DocsRoute } from "../routes.ts"
import { ButtonLink } from "../ui/Button.ts"
import { Sample } from "../ui/Sample.ts"
import { shellLines } from "../engine/shell.ts"
import { Composer } from "../workbench/Composer.ts"
import { makeWorkbench } from "../workbench/Workbench.ts"

const install = "npm install effect-comfy effect @effect/platform-node"

export const Hero = makeWorkbench({
  name: "Hero",
  plays: true,
  lead: (h, bench) =>
    h.header
      .class("lead hero")
      .children(
        h.h1("Write ComfyUI workflows in TypeScript"),
        h.p
          .class("lead-summary")
          .children(
            "Every node on your server becomes a TypeScript function, so wrong links show up before you run anything. effect-comfy is built on ",
            h.a.attr("href", "https://effect.website").children("Effect"),
            " and reports each run’s progress as it happens."
          ),
        h.div
          .class("hero-start")
          .children(
            ButtonLink(h, { href: DocsRoute.Guide.href({ params: { id: "get-started" } }) }).children("Get started"),
            ButtonLink(h, { href: DocsRoute.Workflows.href(), look: "outline" }).children("Browse workflows")
          ),
        h.div
          .class("hero-install")
          .children(Sample(h, { key: "install", props: { code: { source: install, lines: shellLines(install) } } })),
        Composer(h, bench)
      )
})
