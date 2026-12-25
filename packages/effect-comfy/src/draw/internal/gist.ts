/**
 * What a node is about, in a few words: the one value that tells most of it to
 * someone who sees only that and its title.
 */
import { Array, Number, Option, Predicate, String } from "effect"
import type { Node, Widget } from "../WorkflowView.ts"
import { WidgetKind } from "./kinds.ts"

// Values that say nothing: there is none, or the node finds one.
const usual: ReadonlyArray<string> = ["", "auto", "default", "none"]

const saysSomething = (text: string): boolean => !Array.contains(usual, String.toLowerCase(text))

const modelEnding = /\.(?:safetensors|sft|ckpt|pth?|gguf|bin|onnx)$/iu

// The name of a file without its folders, and without the ending that says it is a model.
const fileName = (path: string): string => String.replace(String.replace(path, /^.*[/\\]/su, ""), modelEnding, "")

const numberText = (value: number | string, places: number): string =>
  Predicate.isNumber(value) ? `${Number.round(value, places)}` : value

// The widgets that a node shows values in: those that nothing is linked to, and those of its rows.
const valuesOf = ({ widgets }: Node): ReadonlyArray<Widget> =>
  Array.filter(
    Array.flatMap(widgets, (widget) => (WidgetKind.$is("Rows")(widget.kind) ? widget.kind.widgets : [widget])),
    ({ linked }) => !linked
  )

const numberOf = (widgets: ReadonlyArray<Widget>, name: string): Option.Option<string> =>
  Option.flatMap(
    Array.findFirst(widgets, (widget) => widget.name === name),
    ({ kind }) =>
      Option.liftPredicate(WidgetKind.$is("Number")(kind) ? numberText(kind.value, kind.places) : "", (text) =>
        saysSomething(text)
      )
  )

// The files of the models that a node loads. The editor does not know every loader, as those of custom nodes.
const models = (widgets: ReadonlyArray<Widget>): Option.Option<string> => {
  const [first, ...others] = Array.flatMap(widgets, ({ kind }) =>
    WidgetKind.$is("Choice")(kind) && (kind.model || modelEnding.test(kind.text)) && saysSomething(kind.text)
      ? [fileName(kind.text)]
      : []
  )
  return first === undefined ? Option.none() : Option.some(others.length > 0 ? `${first} +${others.length}` : first)
}

const words = (widgets: ReadonlyArray<Widget>): Option.Option<string> =>
  Array.findFirst(
    Array.flatMap(widgets, ({ kind }) =>
      WidgetKind.$is("TextBox")(kind) || WidgetKind.$is("Markdown")(kind)
        ? [String.trim(String.replaceAll(String.slice(kind.text, 0, 200), /\s+/gu, " "))]
        : []
    ),
    (text) => text !== ""
  )

const size = (widgets: ReadonlyArray<Widget>): Option.Option<string> =>
  Option.map(
    Option.all([numberOf(widgets, "width"), numberOf(widgets, "height")]),
    ([width, height]) => `${width} \u{d7} ${height}`
  )

// How a sampler is set: its steps and its CFG, or the one of these that no link feeds.
const sampling = (widgets: ReadonlyArray<Widget>): Option.Option<string> => {
  const own = Array.getSomes([
    Option.map(numberOf(widgets, "steps"), (steps) => `${steps} steps`),
    Option.map(numberOf(widgets, "cfg"), (cfg) => `cfg ${cfg}`)
  ])
  return own.length > 0 ? Option.some(Array.join(own, " \u{b7} ")) : Option.none()
}

// What says little of what a node does: how a file is written, a number that is
// different each time, and what is nearly always the same.
const plain: ReadonlyArray<string> = [
  "filename_prefix",
  "format",
  "codec",
  "seed",
  "noise_seed",
  "batch_size",
  "upscale_method"
]

// The names that nodes give to a key or a password. ComfyUI saves its value as any other, and shows it.
const secretName =
  /^(?:.*_)?(?:api_?key|secret|secret_?key|password|passwd|(?:access|auth|api|bearer|hf|civitai)_?token)$|^token$/iu

/** The widgets of a node that hold a key or a password, by what they are called. */
export const secretsOf = ({ widgets }: Node): ReadonlyArray<Widget> =>
  Array.filter(widgets, (widget) => secretName.test(widget.name) && valueOf(widget) !== "")

// Whether a value says only that something is so, which says nothing without what that is.
const isSwitch = (text: string): boolean => /^(?:enabled?|disabled?|true|false|yes|no|on|off)$/iu.test(text)

const valueOf = ({ kind }: Widget): string =>
  WidgetKind.$is("Choice")(kind)
    ? Option.isSome(kind.file) || kind.model
      ? fileName(kind.text)
      : kind.text
    : WidgetKind.$is("Text")(kind)
      ? kind.text
      : WidgetKind.$is("Number")(kind) || WidgetKind.$is("Slider")(kind)
        ? numberText(kind.value, kind.places)
        : WidgetKind.$is("Toggle")(kind)
          ? Option.match(kind.labels, {
              onNone: () => (kind.on ? "on" : "off"),
              onSome: ({ off, on }) => (kind.on ? on : off)
            })
          : ""

// A number or a switch needs its name with it. In a node that is no more than a value, that is the title.
const told = (widget: Widget): string => {
  const value = valueOf(widget)
  const { kind, label, name } = widget
  const isWord = (WidgetKind.$is("Choice")(kind) || WidgetKind.$is("Text")(kind)) && !isSwitch(value)
  return value === "" || isWord || name === "value" ? value : `${label} ${value}`
}

const first = (widgets: ReadonlyArray<Widget>): Option.Option<string> =>
  Array.findFirst(
    Array.map(
      Array.filter(widgets, ({ name }) => !Array.contains(plain, name)),
      (widget) => told(widget)
    ),
    (text) => saysSomething(text)
  )

/** The value of a node that tells most of it, if it has any that does. */
export const gistOf = (node: Node): Option.Option<string> => {
  const secrets = secretsOf(node)
  const widgets = Array.filter(valuesOf(node), (widget) => !Array.contains(secrets, widget))
  return Option.firstSomeOf([models(widgets), words(widgets), sampling(widgets), size(widgets), first(widgets)])
}
