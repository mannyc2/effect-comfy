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
            "Every node on your server becomes a function. The compiler refuses a link that doesn’t fit, and a run streams its progress until the images are yours. effect-comfy is built on ",
            h.a.attr("href", "https://effect.website").children("Effect"),
            ", a TypeScript library for work that can fail, take long or be stopped halfway."
          ),
        h.div
          .class("hero-start")
          .children(
            ButtonLink(h, { href: DocsRoute.Guide.href({ params: { id: "get-started" } }) }).children("Get started"),
            Sample(h, { key: "install", props: { code: { source: install, lines: shellLines(install) } } })
          ),
        Composer(h, bench)
      )
})
