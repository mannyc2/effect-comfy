/** Where a run goes, what it made, and which of the numbers around it are real. */
import { Record } from "effect"
import type { Html } from "effect/ui/html"
import { spoken } from "../data/Time.ts"
import { Button } from "../ui/Button.ts"
import { ask, type Asked, type Bench } from "./Workbench.ts"

/** Of a run on a ComfyUI that is over, with a link to what it saved. */
const Real = (h: Html.H<Asked>, { file, kept }: NonNullable<Bench["made"]>, took: number, nodes: number) =>
  kept >= nodes
    ? ["Your ComfyUI still had this. It runs a workflow again only when something in it has changed. "]
    : [
        "Your ComfyUI made ",
        file === null ? "it" : h.a.attrs({ href: file.href, target: "_blank" }).children(file.name),
        ` in ${spoken(took)}${kept === 0 ? "" : `, and still had ${kept} of its ${nodes} nodes`}. `
      ]

/** Of the picture that the page shows, if the workflow's own is not what it is. */
const painted: Readonly<Record<NonNullable<Bench["made"]>["by"], string>> = {
  painter: "This page has no image model. A small painter of its own made this picture from your prompt. ",
  chance:
    "This page has no image model. A small painter of its own made this picture, and it knows no word of your prompt. ",
  model: "Your ComfyUI made this picture. ",
  recipe: ""
}

/** `own` says what a run without a model gives on this page. */
export const Told = (
  h: Html.H<Asked>,
  { made, mode, page, setup, yours }: Bench,
  { also = "", own }: { readonly own: string; readonly also?: string }
) => {
  const isOpened = page.opened !== undefined
  const took = yours !== undefined && made?.by === "model" ? made.took : null
  const picture = made === undefined || made.href === null ? "" : painted[made.by]
  return h.p
    .class("honest")
    .children(
      ...(yours !== undefined
        ? mode === "live"
          ? ["Your ComfyUI is at it. It stops when you change a value or go to another page. "]
          : made === undefined || took === null
            ? [picture, "A run goes to your ComfyUI. "]
            : Real(h, made, took, Record.keys(setup.workflow).length)
        : [
            made?.by === "recipe" && made.href !== null ? `${own} ` : picture,
            Button(h, { look: "word", onPress: ask.connect }).children("Run it on your own ComfyUI"),
            " to see what a model makes. "
          ]),
      also,
      took !== null
        ? `Its memory${isOpened ? " is" : " and votes are"} made up.`
        : `Times${isOpened ? " and memory" : ", memory and votes"} are made up. Nobody has measured them yet.`
    )
}
