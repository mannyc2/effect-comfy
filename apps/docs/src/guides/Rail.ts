/** All guides, with the steps of the one that is open. */
import { Array } from "effect"
import type { Html } from "effect/ui/html"
import { DocsRoute } from "../routes.ts"
import { type Entry, type Guide, Section } from "./Guide.ts"

interface Options {
  readonly guides: ReadonlyArray<Entry>
  readonly guide: Guide
  /** The step that is being read. */
  readonly at: string
}

export const Rail = <M>(h: Html.H<M>, { at, guide, guides }: Options) =>
  h.nav
    .class("rail")
    .attr("aria-label", "Guides")
    .children(
      Array.map(Section.literals, (section) => {
        const own = Array.filter(guides, (each) => each.section === section)
        return own.length === 0
          ? null
          : h.section.key(section).children(
              h.h2(section),
              h.ul.children(
                Array.map(own, ({ id, title }) => {
                  const isHere = id === guide.id
                  return h.li.key(id).children(
                    h.a
                      .attrs({
                        href: DocsRoute.Guide.href({ params: { id } }),
                        "aria-current": isHere ? "page" : undefined
                      })
                      .children(title),
                    isHere &&
                      h.ul.class("rail-steps").children(
                        Array.map(guide.steps, (step) =>
                          h.li.key(step.id).children(
                            h.a
                              .class(at === step.id && "is-read")
                              .attr("href", `#${step.id}`)
                              .children(step.title)
                          )
                        )
                      )
                  )
                })
              )
            )
      })
    )
