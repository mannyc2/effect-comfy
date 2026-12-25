/** Values that someone changed, put in the drawing of a workflow. */
import { Array, Option, Record, Predicate } from "effect"
import { WorkflowView } from "effect-comfy/draw"
import { NodeSpec } from "effect-comfy/workflow"
import type { Value } from "../data/Doc.ts"
import type { Specs } from "./code.ts"

const { WidgetKind } = WorkflowView

/** What a widget shows with another value. One that can't show it stays as it is. */
export const showing = (kind: WorkflowView.WidgetKind, value: Value): WorkflowView.WidgetKind => {
  if (Predicate.isString(value)) {
    return WidgetKind.$is("Choice")(kind)
      ? { ...kind, text: value, first: false, last: false }
      : WidgetKind.$is("Text")(kind) || WidgetKind.$is("TextBox")(kind) || WidgetKind.$is("Markdown")(kind)
        ? { ...kind, text: value }
        : WidgetKind.$is("Number")(kind)
          ? { ...kind, value }
          : kind
  }
  if (Predicate.isBoolean(value)) {
    return WidgetKind.$is("Toggle")(kind) ? { ...kind, on: value } : kind
  }
  return WidgetKind.$is("Number")(kind) || WidgetKind.$is("Slider")(kind)
    ? { ...kind, value }
    : WidgetKind.$is("Choice")(kind)
      ? { ...kind, text: `${value}` }
      : kind
}

/** How far along its range a number is, for those whose range is short enough to show that. */
const shareOf = (specs: Specs, classType: string, name: string, value: Value): Option.Option<number> =>
  Option.flatMap(Record.get(specs, classType), ({ inputs }) =>
    Option.flatMap(
      Array.findFirst(inputs, (input) => input.name === name),
      ({ spec }) =>
        (NodeSpec.InputSpec.guards.Int(spec) || NodeSpec.InputSpec.guards.Float(spec)) &&
        Predicate.isNumber(value) &&
        spec.min !== undefined &&
        spec.max !== undefined &&
        spec.max > spec.min
          ? Option.some(Math.min(1, Math.max(0, (value - spec.min) / (spec.max - spec.min))))
          : Option.none()
    )
  )

/** The view with the values that `valueFor` has for its widgets. */
export const withValues = (
  view: WorkflowView.WorkflowView,
  specs: Specs,
  valueFor: (node: string, widget: string) => Option.Option<Value>
): WorkflowView.WorkflowView => ({
  ...view,
  nodes: Array.map(view.nodes, (node) => ({
    ...node,
    widgets: Array.map(node.widgets, (widget) =>
      Option.match(valueFor(node.id, widget.name), {
        onNone: () => widget,
        onSome: (value) => {
          const kind = showing(widget.kind, value)
          const share = shareOf(specs, node.classType, widget.name, value)
          return {
            ...widget,
            kind:
              WidgetKind.$is("Number")(kind) && Option.isSome(kind.share) && Option.isSome(share)
                ? { ...kind, share, lowest: share.value === 0, highest: share.value === 1 }
                : WidgetKind.$is("Slider")(kind) && Option.isSome(share)
                  ? { ...kind, share: share.value }
                  : kind
          }
        }
      })
    )
  }))
})
