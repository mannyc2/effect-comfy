/** A figure of the home page shows what the library does, and the code that does it to those who want to see that. */
import { Schema } from "effect"
import type { Html } from "effect/ui/html"
import { Segments } from "../ui/Segments.ts"

export const FigureView = Schema.Literals(["demo", "code"])
export type FigureView = typeof FigureView.Type
const isView = Schema.is(FigureView)

export const Views = <M>(
  h: Html.H<M>,
  { onPick, value }: { readonly value: FigureView; readonly onPick: (view: FigureView) => M }
) =>
  Segments(h, {
    name: "Show",
    value,
    items: [
      { value: "demo", label: "Demo" },
      { value: "code", label: "Code" }
    ],
    onPick: (picked) => onPick(isView(picked) ? picked : value)
  })
