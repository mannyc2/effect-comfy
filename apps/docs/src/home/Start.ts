/** The end of the first page: a canvas for a workflow of your own, or one to begin with for each thing to make. */
import { Array } from "effect"
import type { Html } from "effect/ui/html"
import type { Kinds } from "../data/Kinds.ts"
import { nameOf } from "../data/Tasks.ts"
import { ChooseFile } from "../open/ChooseFile.ts"
import { Place } from "../open/Place.ts"
import { DocsRoute } from "../routes.ts"
import { buttonClass } from "../ui/Button.ts"
import { Goes } from "../ui/Goes.ts"
import { Shot } from "../workflows/Shot.ts"

export const Start = <M>(h: Html.H<M>, { all, kinds }: Kinds) =>
  h.section
    .class("part is-on-canvas canvas-scope start")
    .attrs({ id: "start", "aria-labelledby": "start-title" })
    .children(
      h.div
        .class("start-yours")
        .children(
          h.div
            .class("part-words")
            .children(
              h.h2.attr("id", "start-title").children("Open your own workflow"),
              h.p.children(
                "Drop in a workflow file or a picture ComfyUI made, and get TypeScript, a graph and notes on likely problems. It all stays in your browser."
              ),
              h.div
                .class("start-choose")
                .children(
                  ChooseFile(h, { key: "choose", props: { class: buttonClass() }, slots: { inside: "Choose a file" } })
                )
            ),
          Place(h, { key: "place" })
        ),
      h.p
        .class("start-or")
        .children(
          "You can also pick one of ",
          h.a.attr("href", DocsRoute.Workflows.href()).children(`the ${all} workflows on this site`),
          ", or follow a guide to ",
          h.a
            .attr("href", DocsRoute.Guide.href({ params: { id: "write-a-workflow" } }))
            .children("write your first one"),
          "."
        ),
      h.ul.class("kinds").children(
        Array.map(kinds, ({ id, name, others, picture, task }) =>
          h.li.key(task).children(
            h.a
              .class("kind")
              .attr("href", DocsRoute.Recipe.href({ params: { id } }))
              .children(
                Shot(h, { id, picture }, { sizes: "(max-width: 40rem) 45vw, (max-width: 62rem) 30vw, 13rem" }),
                h.strong(nameOf(task), Goes(h)),
                h.span(name)
              ),
            h.a
              .class("kind-others")
              .attr("href", DocsRoute.Workflows.href({ search: { make: task } }))
              .children(`or ${others} others`)
          )
        )
      )
    )
