/** What to do with a workflow: run it here, or use it somewhere else. */
import type { Html } from "effect/ui/html"
import { spoken } from "../data/Time.ts"
import { Use } from "../recipe/Use.ts"
import { Button } from "../ui/Button.ts"
import { ask, type Asked, type Bench } from "./Workbench.ts"

export const Actions = (h: Html.H<Asked>, bench: Bench) => {
  const { again, changes, doc, isChanged, mode, page, result } = bench
  const { models, opened, recipe, template } = page
  return h.div.class("lead-actions").children(
    Button(h, { icon: mode === "live" ? "stop" : "play", onPress: ask.run(mode) }).children(
      mode === "live" ? "Stop" : isChanged ? "Run it with your changes" : "Run it"
    ),
    Use(h, {
      key: "use",
      props: {
        id: recipe.id,
        title: recipe.title,
        template,
        models,
        changes,
        arrangement: doc.arrangement,
        source: doc.code.typescript.source,
        picture: result,
        ...(opened !== undefined && {
          own: {
            file: opened.file,
            isOnDisk: opened.isOnDisk,
            isStrange: opened.packs.length + opened.strays.length > 0
          }
        })
      }
    }),
    again !== undefined &&
      mode === "still" &&
      h.p
        .class("lead-again")
        .children(
          `${again.nodes} of its ${again.of} nodes run again, in ${spoken(again.seconds)}. ComfyUI still has the rest.`
        )
  )
}
