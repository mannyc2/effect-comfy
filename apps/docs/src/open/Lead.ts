/** What a workflow that someone opened is, what it needs, and what is odd about it. */
import { Array } from "effect"
import type { Html } from "effect/ui/html"
import { MachineChoice } from "../app/MachineChoice.ts"
import { fitOf } from "../data/Gpus.ts"
import type { Opened } from "../data/Opened.ts"
import { spoken } from "../data/Time.ts"
import { Files } from "../recipe/Files.ts"
import { DocsRoute } from "../routes.ts"
import { FileList } from "../ui/FileList.ts"
import { Peek } from "../ui/Peek.ts"
import { Actions } from "../workbench/Actions.ts"
import { memoryOf, sinceOf } from "../workbench/Facts.ts"
import { Findings, Lacks } from "../workbench/Findings.ts"
import { Told } from "../workbench/Told.ts"
import type { Asked, Bench } from "../workbench/Workbench.ts"

const counted = (count: number, one: string, more: string): string => (count === 1 ? one : `${count} ${more}`)

/** Where its custom nodes are from, as far as the file says it. */
const Packs = <M>(h: Html.H<M>, { packs, strays }: Pick<Opened, "packs" | "strays">) =>
  FileList(h, [
    ...Array.map(packs, ({ classes, name, url }) => ({ name, href: url, says: Array.join(classes, ", ") })),
    ...Array.map(strays, (name) => ({
      name,
      href: `https://registry.comfy.org/?search=${encodeURIComponent(name)}`,
      says: "The file doesn’t say which pack it is from"
    }))
  ])

/** A list as it is said, of parts that can be more than words. */
const listed = <A>(parts: ReadonlyArray<A>): ReadonlyArray<A | string> =>
  Array.flatMap(parts, (part, index) => (index === 0 ? [part] : [index === parts.length - 1 ? " and " : ", ", part]))

export const OpenedLead = (h: Html.H<Asked>, bench: Bench) => {
  const { cost, gpu, lacking, page, took } = bench
  const { models, opened, recipe } = page
  if (opened === undefined) {
    return h.header.class("lead").children(h.h1(recipe.title))
  }
  const { isResult, like, packs, reads, strays } = opened
  const { fits, seconds } = fitOf(cost, gpu)
  const strange = packs.length + strays.length
  const needs = [
    ...(models.length > 0
      ? [
          Peek(h, {
            key: "files",
            props: { words: counted(models.length, "a model file", "model files"), title: "Where the files go" },
            slots: { body: Files(h, models, lacking) }
          })
        ]
      : []),
    ...(strange > 0
      ? [
          Peek(h, {
            key: "packs",
            props: {
              words:
                packs.length === 0
                  ? counted(strays.length, "a custom node", "custom nodes")
                  : counted(packs.length, "a pack of custom nodes", "packs of custom nodes"),
              title: "Custom nodes"
            },
            slots: { body: Packs(h, { packs, strays }) }
          })
        ]
      : []),
    ...(reads.length > 0
      ? [
          Peek(h, {
            key: "reads",
            props: {
              words: counted(reads.length, "a file of yours", "files of yours"),
              title: "In ComfyUI’s input folder"
            },
            slots: {
              body: FileList(
                h,
                Array.map(reads, (name) => ({ name }))
              )
            }
          })
        ]
      : [])
  ]
  return h.header.class("lead opened-lead").children(
    h.h1(recipe.title),
    h.p.class("lead-summary").children(recipe.summary),
    h.div
      .class("lead-facts")
      .children(
        needs.length > 0 && ["It needs ", ...listed(needs), ". "],
        "On ",
        MachineChoice(h, { key: "machine", props: { look: "word" } }),
        took !== undefined
          ? ` it took ${spoken(took)}. ${memoryOf(cost, gpu)}`
          : like === undefined
            ? " nobody can say how long it takes. This site has nothing like it. "
            : [
                fits
                  ? ` it should take ${spoken(seconds)}${sinceOf(cost, recipe.cost, gpu)}, going by `
                  : " it wouldn’t run, going by ",
                h.a.attr("href", DocsRoute.Recipe.href({ params: { id: like.id } })).children(like.title),
                ". ",
                memoryOf(cost, gpu)
              ]
      ),
    Actions(h, bench),
    Lacks(h, bench),
    Told(h, bench, {
      own: `This page has no model, so a run here gives ${isResult ? "the picture that came with it" : "nothing to see"}.`,
      also: "The file doesn’t leave your browser. "
    }),
    Findings(h, bench)
  )
}
