/** What a workflow is, what a run takes on your card, and what to do with it. */
import { String } from "effect"
import type { Html } from "effect/ui/html"
import { MachineChoice } from "../app/MachineChoice.ts"
import { fitOf } from "../data/Gpus.ts"
import { spoken } from "../data/Time.ts"
import { Peek } from "../ui/Peek.ts"
import { Actions } from "../workbench/Actions.ts"
import { gigabytes, memoryOf, sinceOf } from "../workbench/Facts.ts"
import { Lacks } from "../workbench/Findings.ts"
import { Told } from "../workbench/Told.ts"
import type { Asked, Bench } from "../workbench/Workbench.ts"
import { Files } from "./Files.ts"

export const Lead = (h: Html.H<Asked>, bench: Bench) => {
  const { cost, gpu, lacking, page, took } = bench
  const { gallery, models, recipe } = page
  const { fits, load, seconds } = fitOf(cost, gpu)
  const isOne = models.length === 1
  return h.header.class("lead").children(
    h.h1(recipe.title),
    h.p
      .class("lead-summary")
      .children(
        recipe.summary,
        gallery !== undefined && [
          " It is from ",
          h.a.attr("href", gallery.href).children("ComfyUI’s gallery"),
          gallery.by === undefined ? "." : `, by ${gallery.by}.`
        ]
      ),
    // No `h.p`: a browser ends a paragraph where a `div` begins, and what opens under a choice is one.
    h.div.class("lead-facts").children(
      "On ",
      MachineChoice(h, { key: "machine", props: { look: "word" } }),
      took !== undefined
        ? ` it took ${spoken(took)}. `
        : fits
          ? ` it takes ${spoken(seconds)}${sinceOf(cost, recipe.cost, gpu)}. `
          : " it doesn’t run. ",
      memoryOf(cost, gpu),
      models.length > 0 && [
        " Its ",
        Peek(h, {
          key: "files",
          props: { words: isOne ? "model file" : `${models.length} model files`, title: "Where the files go" },
          slots: { body: Files(h, models, lacking) }
        }),
        ` ${isOne ? "is" : "are"} ${gigabytes(recipe.bytes / 1e9)}, and the first run reads ${
          isOne ? "it" : "them"
        } in ${String.replace(spoken(load), /^less than a second$/, "no time")}.`
      ]
    ),
    Actions(h, bench),
    Lacks(h, bench),
    Told(h, bench, { own: `This page has no model, so a run here gives ${recipe.title}’s own picture.` })
  )
}
