/**
 * Keys and passwords in the widgets of nodes. ComfyUI saves one as any other
 * value, and shows it, so all there is to go by is what things are called.
 */
import { Array, Option, Predicate, String } from "effect"
import type { Link, Node, Widget } from "../WorkflowView.ts"
import { WidgetKind } from "./kinds.ts"

const secretName =
  /api_?keys?$|^(?:.*_)?(?:(?:access|private|secret)_?key|secret|password|passwd|credentials?|(?:access|auth|api|bearer|refresh|session|hf|civitai)_?token)$|^token$/

// `openaiApiKey`, `API Key` and `model.api-key` all as `…api_key`.
const isSecretName = (name: string): boolean =>
  secretName.test(
    String.toLowerCase(String.replace(String.replace(name, /([a-z\d])([A-Z])/g, "$1_$2"), /[\s.-]+/g, "_"))
  )

// What a primitive holds is shown as a choice where nothing tells what it is.
const hasText = ({ kind }: Widget): boolean =>
  (WidgetKind.$is("Text")(kind) ||
    WidgetKind.$is("Choice")(kind) ||
    WidgetKind.$is("TextBox")(kind) ||
    WidgetKind.$is("Markdown")(kind)) &&
  String.isNonEmpty(String.trim(kind.text))

/**
 * The nodes with each widget marked that holds a key or a password. A node that has
 * one text and gives it to an input for a key, as a primitive does, holds that key.
 */
export const marked = (nodes: ReadonlyArray<Node>, links: ReadonlyArray<Link>): ReadonlyArray<Node> => {
  const inputs = new Map(Array.map(nodes, (node) => [node.id, node.inputs] as const))
  const feeding = new Set(
    Array.map(
      Array.filter(links, ({ to }) =>
        Option.exists(
          Option.flatMap(Option.fromUndefinedOr(inputs.get(to.nodeId)), (slots) => Array.get(slots, to.slot)),
          ({ label, name }) => isSecretName(name) || isSecretName(label)
        )
      ),
      ({ from }) => from.nodeId
    )
  )
  const mark = (widget: Widget, isKey: boolean): Widget => {
    if (WidgetKind.$is("Rows")(widget.kind)) {
      return {
        ...widget,
        kind: WidgetKind.Rows({ widgets: Array.map(widget.kind.widgets, (each) => mark(each, isKey)) })
      }
    }
    return hasText(widget) && (isKey || isSecretName(widget.name) || isSecretName(widget.label))
      ? { ...widget, secret: true }
      : widget
  }
  return Array.map(nodes, (node) => {
    const isKey = feeding.has(node.id) && Array.countBy(node.widgets, (widget) => hasText(widget)) === 1
    return { ...node, widgets: Array.map(node.widgets, (widget) => mark(widget, isKey)) }
  })
}

/** Those of these widgets that are marked, also in the rows of a list. */
export const secretsOf = (widgets: ReadonlyArray<Widget>): ReadonlyArray<Widget> =>
  Array.filter(
    Array.flatMap(widgets, (widget) => (WidgetKind.$is("Rows")(widget.kind) ? widget.kind.widgets : [widget])),
    ({ secret }) => Predicate.isNotUndefined(secret) && secret
  )
