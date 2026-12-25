/**
 * What to look at in a workflow as it is set: what ComfyUI refuses, what does
 * nothing, and what is unusual. Point at one, and a cable swings to its node.
 */
import { Array, Option } from "effect"
import type { Html } from "effect/ui/html"
import type { ModelFile } from "../data/RecipePage.ts"
import type { Finding } from "../describe/findings.ts"
import { Button, ButtonLink } from "../ui/Button.ts"
import { Icon, type IconName } from "../ui/Icon.ts"
import { find, type World, worldOf } from "../viewer/world.ts"
import { ask, type Asked, type Bench } from "./Workbench.ts"

const icons: Readonly<Record<Finding["weight"], IconName>> = { refused: "alert", likely: "alert", known: "note" }

/** Where the workflow says to get a file that is missing. */
const sourceOf = (models: ReadonlyArray<ModelFile>, { file }: Finding): Option.Option<string> =>
  Option.flatMapNullishOr(
    Array.findFirst(models, (model) => model.file === file),
    ({ url }) => url
  )

const Row = (
  h: Html.H<Asked>,
  world: World,
  {
    finding,
    name,
    source
  }: { readonly finding: Finding; readonly name: string; readonly source: Option.Option<string> }
) => {
  const { at, fix, id, text, title, weight } = finding
  const type = Option.map(find(world, at ?? null), ({ node }) => node.type)
  const point = at === undefined ? ask.leave : ask.point({ focus: at, from: `[data-words="${name}"]` })
  return h.li
    .key(id)
    .class("finding", `is-${weight}`)
    .attr("data-wire", Option.getOrUndefined(type))
    .on("pointerenter", point)
    .on("pointerleave", ask.leave)
    .children(
      Icon(h, icons[weight]),
      h.div
        .class("finding-words")
        .children(
          h.h3.children(
            at === undefined
              ? title
              : h.button
                  .class("finding-title")
                  .attr("type", "button")
                  .on("click", ask.look(at))
                  .on("focus", point)
                  .on("blur", ask.leave)
                  .children(title)
          ),
          h.p(text)
        ),
      (fix !== undefined || Option.isSome(source)) &&
        h.div
          .class("finding-fix")
          .children(
            Option.isSome(source) &&
              ButtonLink(h, { look: "outline", small: true, href: source.value }).children("Download"),
            fix !== undefined &&
              Button(h, { look: "outline", small: true, onPress: ask.setAll(fix.values) }).children(fix.label)
          ),
      at !== undefined && h.span.class("finding-end").attrs({ "data-words": name, "aria-hidden": "true" })
    )
}

/** A list of them under a title of their own. */
const Group = (
  h: Html.H<Asked>,
  { doc, page }: Bench,
  {
    findings,
    name,
    title
  }: { readonly findings: ReadonlyArray<Finding>; readonly name: string; readonly title: string }
) =>
  findings.length > 0 &&
  h.section
    .class("findings")
    .attr("aria-labelledby", name)
    .children(
      h.h2.attr("id", name).children(title),
      h.ul.children(
        Array.map(findings, (finding, index) =>
          Row(h, worldOf(doc), { finding, name: `${name}-${index}`, source: sourceOf(page.models, finding) })
        )
      )
    )

export const Findings = (h: Html.H<Asked>, bench: Bench) => {
  const { findings } = bench
  return Group(h, bench, {
    findings,
    name: "findings",
    title: Array.every(findings, ({ weight }) => weight === "known") ? "Good to know" : "Worth a look"
  })
}

/** What a ComfyUI that is connected hasn't, without which it refuses the workflow. */
export const Lacks = (h: Html.H<Asked>, bench: Bench) =>
  Group(h, bench, {
    findings: bench.lacking?.findings ?? [],
    name: "lacks",
    title: "Your ComfyUI can’t run it yet"
  })
