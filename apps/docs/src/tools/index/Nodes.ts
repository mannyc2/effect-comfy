/** A workflow on the canvas, wired to what the tools do with it. Each of them shows that, and leads to its page. */
import { Array, Option } from "effect"
import { DiagramView } from "effect-diagram/ui"
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { DocsRoute } from "../../routes.ts"
import { Cable, Socket } from "../../ui/Cable.ts"
import { CodeBlock } from "../../ui/Code.ts"
import { rowsOf } from "./differences.ts"
import type { Material } from "./Material.ts"

const Tool = <M, R>(
  h: Html.H<M>,
  options: { readonly name: string; readonly title: string; readonly href: string; readonly body: View.Content<M, R> }
) =>
  h.a
    .key(options.name)
    .class("tool-node", `is-${options.name}`)
    .attr("href", options.href)
    .children(
      h.span.class("tool-title").children(options.title),
      h.div.class("tool-body").children(options.body),
      h.span.class("drop-socket").attrs({ "data-socket": "", "aria-hidden": "true" })
    )

/** Its canvas as it is, with what it made on the node that shows it. */
const Canvas = <M>(h: Html.H<M>, { drawing: { at, scene }, result, title }: Material) =>
  h.div
    .class("mini-canvas")
    .style({ "--ratio": `${scene.width / scene.height}` })
    .children(
      DiagramView(h, scene, { scheme: "dark", label: `The nodes of ${title}` }),
      result !== undefined &&
        h.img.attrs({ src: result.href, alt: "", decoding: "async" }).style({
          left: `${((result.box.x - at.x) / scene.width) * 100}%`,
          top: `${((result.box.y - at.y) / scene.height) * 100}%`,
          width: `${(result.box.width / scene.width) * 100}%`,
          height: `${(result.box.height / scene.height) * 100}%`
        })
    )

const Picture = <M>(h: Html.H<M>, material: Material) =>
  h.div.class("mini").children(
    material.result !== undefined &&
      h.img.class("mini-behind").attrs({ src: material.result.href, alt: "", decoding: "async" }),
    h.div.class("mini-window").children(Canvas(h, material))
  )

const Differences = <M>(h: Html.H<M>, { near, title }: Material & { readonly near: NonNullable<Material["near"]> }) => {
  const rows = rowsOf(near.differences)
  return rows.length === 0
    ? h.p("The same parts and settings, from another file.")
    : h.table
        .class("mini-table")
        .attr("aria-label", `What ${near.title} has instead of ${title}`)
        .children(
          h.tbody.children(
            Array.map(rows, ({ from, name, to }) =>
              h.tr.key(name).children(h.th.attr("scope", "row").children(name), h.td(from), h.td(to))
            )
          )
        )
}

export const Tools = <M>(h: Html.H<M>, material: Material) => {
  const { code, file, id, near } = material
  return h.div.class("tools-does").children(
    Tool(h, {
      name: "draw",
      title: "Make a picture of it",
      href: DocsRoute.Picture.href({ search: { of: id } }),
      body: Picture(h, material)
    }),
    near !== null &&
      Tool(h, {
        name: "compare",
        title: `Compare it with ${near.title}`,
        href: DocsRoute.Compare.href({ search: { a: id, b: near.id } }),
        body: Differences(h, { ...material, near })
      }),
    Tool(h, {
      name: "open",
      title: "Open it, with its code",
      href: file === null ? DocsRoute.Recipe.href({ params: { id } }) : DocsRoute.Yours.href({ search: { file: id } }),
      body: CodeBlock(h, { source: "", lines: code })
    })
  )
}

/** From the workflow to one of them. */
export const Wire = <M>(h: Html.H<M>, name: string) =>
  Cable(h, { from: `[data-cable="workflow"]`, to: Option.some(`.is-${name} > .drop-socket`), wire: "*" })

export const WorkflowSocket = <M>(h: Html.H<M>) => Socket(h, "workflow")
