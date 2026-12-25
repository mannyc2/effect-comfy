/** The nodes that go with what someone looks for: what each takes at its left, and what it gives at its right. */
import { Array } from "effect"
import type { Html } from "effect/ui/html"
import { DocsRoute } from "../../routes.ts"
import { marked } from "../../search/marked.ts"
import type { Entry } from "../nodes/Data.ts"

const Dots = <M>(h: Html.H<M>, types: ReadonlyArray<string>) =>
  h.span
    .class("listed-dots")
    .children(Array.map(types, (type) => h.span.key(type).attrs({ "data-wire": type, title: type })))

const listed = (types: ReadonlyArray<string>): string =>
  types.length === 0
    ? "nothing"
    : Array.join(
        Array.map(types, (type) => (type === "*" ? "anything" : type)),
        ", "
      )

export const List = <M>(
  h: Html.H<M>,
  options: {
    readonly entries: ReadonlyArray<Entry>
    readonly find: string
    readonly onPoint: (name: string) => M
    readonly onLeave: M
  }
) =>
  h.ol.class("listed").children(
    Array.map(options.entries, ({ gives, isPaid, name, nodes, takes, title }) => {
      const given = Array.dedupe(gives)
      return h.li.key(name).children(
        h.a
          .attrs({
            href: DocsRoute.ToolNode.href({ params: { name }, search: {} }),
            "aria-label": `${title}. Takes ${listed(takes)}. Gives ${listed(given)}. ${nodes === 0 ? "In no template." : `${nodes} in the templates.`}`
          })
          .on("pointerenter", options.onPoint(name))
          .on("pointerleave", options.onLeave)
          .on("focus", options.onPoint(name))
          .on("blur", options.onLeave)
          .children(
            Dots(h, takes),
            h.span
              .class("listed-name")
              .children(
                Array.map(marked(title, options.find), ({ isMarked, text }, index) =>
                  isMarked ? h.mark.key(`${index}`).children(text) : h.span.key(`${index}`).children(text)
                )
              ),
            Dots(h, given),
            h.span.class("listed-count").children(isPaid === true ? "paid" : nodes === 0 ? "" : `${nodes}`)
          )
      )
    })
  )
