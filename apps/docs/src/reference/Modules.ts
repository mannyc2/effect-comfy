/** Every module by its entry point, and before them what is about all of them. */
import { Array } from "effect"
import type { Html } from "effect/ui/html"
import { DocsRoute } from "../routes.ts"
import { Goes } from "../ui/Goes.ts"
import type { Index } from "./Data.ts"
import { Says } from "./Name.ts"

const aboutAll = [
  {
    title: "Errors",
    href: DocsRoute.Errors.href(),
    says: "Everything that can go wrong, what each error carries, which calls give it and how to answer it."
  },
  {
    title: "Layers",
    href: DocsRoute.Layers.href(),
    says: "Choose what your program needs and what gives it, and take the layer along."
  },
  {
    title: "The comfy command",
    href: DocsRoute.Commands.href(),
    says: "Every command with its flags, and one call of each."
  }
]

export const Modules = <M>(h: Html.H<M>, { entries }: Index) =>
  h.div.children(
    h.ul
      .class("about-all")
      .children(
        Array.map(aboutAll, ({ href, says, title }) =>
          h.li.key(title).children(h.a.attr("href", href).children(h.strong(title, Goes(h)), h.span(says)))
        )
      ),
    ...Array.map(entries, ({ from, id, modules, says }) =>
      h.section
        .key(id)
        .class("entry-point")
        .attr("id", id)
        .children(
          h.div.class("entry-point-head").children(h.h2.children(h.code(from)), h.p.children(Says(h, says))),
          h.ul.children(
            Array.map(modules, ({ name, says: about }) =>
              h.li
                .key(name)
                .children(
                  h.a.attr("href", DocsRoute.Module.href({ params: { entry: id, module: name } })).children(name),
                  h.p.children(Says(h, about))
                )
            )
          )
        )
    )
  )
