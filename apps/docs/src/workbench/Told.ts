/** Where a run goes, what it made, and which of the numbers around it are real. */
import { Record } from "effect"
import type { Html } from "effect/ui/html"
import { spoken } from "../data/Time.ts"
import { Button } from "../ui/Button.ts"
import { ask, type Asked, type Bench } from "./Workbench.ts"

/** Of a run on a ComfyUI, with a link to what it saved. */
const Real = (h: Html.H<Asked>, { file, kept, took }: NonNullable<Bench["made"]>, nodes: number) =>
  took === null
    ? ["Your ComfyUI is at it. "]
    : kept >= nodes
      ? ["Your ComfyUI still had this. It runs a workflow again only when something in it has changed. "]
      : [
          "Your ComfyUI made ",
          file === null ? "it" : h.a.attrs({ href: file.href, target: "_blank" }).children(file.name),
          ` in ${spoken(took)}${kept === 0 ? "" : `, and still had ${kept} of its ${nodes} nodes`}. `
        ]

/** Of a run that the page played. */
const playedBy = (by: NonNullable<Bench["made"]>["by"], own: string): string =>
  by === "painter"
    ? "This page has no image model. A small painter of its own made this picture from your prompt. "
    : by === "chance"
      ? "This page has no image model. A small painter of its own made this picture, and it knows no word of your prompt. "
      : `${own} `

/** `own` says what a run without a model gives on this page. */
export const Told = (
  h: Html.H<Asked>,
  { made, page, setup, yours }: Bench,
  { also = "", own }: { readonly own: string; readonly also?: string }
) => {
  const isOpened = page.opened !== undefined
  const isTimed = yours !== undefined && made !== undefined && made.took !== null
  return h.p
    .class("honest")
    .children(
      ...(yours !== undefined
        ? made === undefined
          ? ["A run goes to your ComfyUI. "]
          : Real(h, made, Record.keys(setup.workflow).length)
        : [
            made === undefined || made.href === null ? "" : playedBy(made.by, own),
            Button(h, { look: "word", onPress: ask.connect }).children("Run it on your own ComfyUI"),
            " to see what a model makes. "
          ]),
      also,
      isTimed
        ? `Its memory${isOpened ? " is" : " and votes are"} made up.`
        : `Times${isOpened ? " and memory" : ", memory and votes"} are made up. Nobody has measured them yet.`
    )
}
