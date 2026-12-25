/** Under the canvas: the way that someone came, as a small graph, what it still needs, and who else goes there. */
import { Array, Option } from "effect"
import type { Html } from "effect/ui/html"
import { DocsRoute } from "../../routes.ts"
import { Button, ButtonLink } from "../../ui/Button.ts"
import { alone, type Chain, goTo, print } from "./chain.ts"
import type { Template } from "./Data.ts"
import type { Known } from "./known.ts"
import { small, trailOf } from "./trail.ts"
import { ToView } from "./ToView.ts"

const hrefOf = (chain: Chain): string =>
  DocsRoute.ToolNode.href({
    params: { name: Option.getOrElse(Array.get(chain.nodes, chain.at), () => "") },
    search: print(chain)
  })

/** An input that nothing comes to yet, though its node can't do without. */
export interface Open {
  readonly node: number
  readonly key: string
  readonly type: string
}

/** The graph of a chain. Each node of it leads to where someone is at that one. */
export const Trail = <M>(
  h: Html.H<M>,
  { chain, known: { titleOf, typeOf } }: { readonly chain: Chain; readonly known: Known }
) => {
  const { height, nodes, width, wires } = trailOf(chain, (name) => titleOf(name).width * 0.86)
  return h.div
    .class("trail-graph")
    .style({ width: `${width}px`, height: `${height}px` })
    .children(
      h.svg
        .class("trail-wires")
        .attr("aria-hidden", "true")
        .children(
          Array.map(wires, ({ path, wire }) =>
            h.g
              .key(`${wire.from} ${wire.output} ${wire.to} ${wire.key}`)
              .attr("data-wire", typeOf(chain, wire))
              .children(h.path.class("trail-casing").attr("d", path), h.path.class("trail-wire").attr("d", path))
          )
        ),
      h.ol.attr("aria-label", "The way you came").children(
        Array.map(nodes, ({ node, width: across, x, y }) =>
          h.li
            .key(`${node}`)
            .style({ left: `${x}px`, top: `${y}px`, width: `${across}px`, height: `${small.height}px` })
            .children(
              h.a
                .attrs({ href: hrefOf(goTo(chain, node)), "aria-current": node === chain.at ? "true" : undefined })
                .children(titleOf(Option.getOrElse(Array.get(chain.nodes, node), () => "")).title)
            )
        )
      )
    )
}

export const Seen = <M>(h: Html.H<M>, templates: ReadonlyArray<Template>) =>
  h.ul.class("seen").children(
    Array.map(templates, ({ id, title }) =>
      h.li.key(id).children(
        h.a.attrs({ href: DocsRoute.Recipe.href({ params: { id } }), "data-tip": title, "aria-label": title }).children(
          h.img.attrs({
            src: `/collection/${id}-tiny.webp`,
            srcset: `/collection/${id}-tiny.webp 112w, /collection/${id}.webp 320w`,
            sizes: "5rem",
            alt: "",
            loading: "lazy",
            decoding: "async"
          })
        )
      )
    )
  )

const seenWords = (count: number, isAlone: boolean): string => {
  if (count === 0) {
    return isAlone ? "No workflow here uses it" : "No workflow here goes this way"
  }
  const does = isAlone ? (count === 1 ? "uses it" : "use it") : count === 1 ? "goes this way" : "go this way"
  return `${count === 1 ? "One workflow" : `${count} workflows`} here ${does}`
}

export const Strip = <M>(
  h: Html.H<M>,
  options: {
    readonly chain: Chain
    readonly known: Known
    readonly open: ReadonlyArray<Open>
    /** The templates that go this way, and how many there are. Nobody knows yet while they load. */
    readonly seen: Option.Option<{ readonly count: number; readonly templates: ReadonlyArray<Template> }>
    readonly isOpening: boolean
    /** It couldn't be put together for the workbench. */
    readonly isLost: boolean
    readonly isLess: boolean
    readonly onOpen: (open: Open) => M
    readonly onWorkbench: M
  }
) => {
  const { chain, isLess, isLost, isOpening, known, onOpen, onWorkbench, open, seen } = options
  const isAlone = chain.nodes.length === 1
  const own = Option.getOrElse(Array.get(chain.nodes, chain.at), () => "")
  return h.section
    .class("trail-strip", isAlone && "is-alone")
    .attr("aria-label", isAlone ? "Who uses it" : "The way you came")
    .children(
      !isAlone &&
        h.div
          .key("way")
          .class("trail-room")
          .onMount(ToView({ on: `${chain.at} ${chain.nodes.length}`, isLess }))
          .children(Trail(h, { chain, known })),
      !isAlone &&
        open.length > 0 &&
        h.p
          .key("open")
          .class("trail-open")
          .children(
            "It still needs ",
            Array.map(open, (each) =>
              h.button
                .key(`${each.node} ${each.key}`)
                .attrs({ type: "button", "data-wire": each.type })
                .on("click", onOpen(each))
                .children(
                  each.key,
                  h.span
                    .class("trail-of")
                    .children(
                      ` of ${known.titleOf(Option.getOrElse(Array.get(chain.nodes, each.node), () => "")).title}`
                    )
                )
            )
          ),
      isLost &&
        h.p.key("lost").attr("role", "alert").children("One of the nodes couldn’t be loaded. Try again in a moment."),
      h.div
        .key("seen")
        .class("trail-seen")
        .children(
          h.p.children(
            Option.match(seen, {
              onNone: () => "Looking through the workflows…",
              onSome: ({ count }) => seenWords(count, isAlone)
            })
          ),
          Option.match(seen, { onNone: () => h.ul.class("seen"), onSome: ({ templates }) => Seen(h, templates) }),
          !isAlone &&
            h.div
              .class("trail-acts")
              .children(
                ButtonLink(h, { small: true, look: "quiet", href: hrefOf(alone(own)) }).children("Start over"),
                Button(h, { small: true, busy: isOpening, onPress: onWorkbench }).children("Open on the workbench")
              )
        )
    )
}
