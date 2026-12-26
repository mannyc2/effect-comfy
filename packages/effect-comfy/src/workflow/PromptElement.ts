/**
 * What goes where in a picture: a list of prompt elements, each one thing and
 * the box it goes in, as ComfyUI's layout nodes read it.
 *
 * MOSS-Image, FLUX 3 and Ideogram 4 each want such a list written their own way
 * in the prompt. ComfyUI has a node for each that does it
 * (`MOSSImageLayoutPrompt`, `Flux3LayoutPrompt`, `BuildJsonPromptIdeogram`), so
 * one list is enough for all three. In the editor it comes from "Create Bounding
 * Boxes", which sorts out a box drawn upside down or past the edge. The layout
 * nodes do not: they write any box into the prompt, and ComfyUI reports no
 * error. A program that makes the list itself, or has a language model make it,
 * checks it here.
 *
 * The editor has no place for a list in a layout node, so
 * `EditorWorkflow.fromApi` refuses a workflow with one. For a workflow to open
 * there, write the list as JSON text in a `PrimitiveStringMultiline`, link that
 * to the `bboxes` of a `CreateBoundingBoxes`, and its `elements` to the layout
 * node.
 *
 * @since 0.0.12
 */
import { Schema } from "effect"

const Edge = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 }))
const bbox = Schema.Tuple([Edge, Edge, Edge, Edge])
  .annotate({ description: "Top, left, bottom and right, in thousandths of the picture's height and width" })
  .check(
    Schema.makeFilter(
      ([top, left, bottom, right]) =>
        (top < bottom && left < right) ||
        `Expected [top, left, bottom, right] with the top above the bottom and the left before the right, got [${top}, ${left}, ${bottom}, ${right}]`
    )
  )
const desc = Schema.String.annotate({ description: "What it looks like" })
const text = Schema.NonEmptyString.annotate({ description: "The words to draw, letter for letter" })
// A JSON Schema has the pattern of a Unicode expression only.
const Color = Schema.String.check(
  Schema.isPattern(/^#[0-9A-F]{6}$/u, { expected: "a color in capitals, such as #F5C542" })
)
const color_palette = Schema.optionalKey(
  Schema.Array(Color).check(Schema.isMaxLength(5)).annotate({ description: "Up to five colors, such as #F5C542" })
)

/**
 * One thing in a picture, and the box it goes in: `obj` for anything that is
 * seen, `text` for words to draw.
 *
 * - `bbox`: the box's top, left, bottom and right, in this order, as whole
 *   thousandths of the picture's height and width. So a box fits a picture of
 *   any size.
 * - `desc`: what it looks like.
 * - `text`: the words, letter for letter. "Create Bounding Boxes" leaves them
 *   empty for a text box that nobody typed any for, which this refuses.
 * - `color_palette`: up to five colors, as `#RRGGBB` in capitals.
 *   `Flux3LayoutPrompt` leaves them out of the prompt: name the colors in `desc`.
 *
 * In a list, what is behind comes first and what is in front last. The prompt
 * given to `Flux3LayoutPrompt` can speak of the first as `<obj_1>` and of the
 * second as `<obj_2>`. The nodes that run FLUX 3 on its maker's servers call
 * them `<box_1>` and `<box_2>`.
 *
 * Its schema says what each key is for, so that a language model can fill it in.
 * What is read with it has its keys in the order that Ideogram 4 was trained on,
 * whatever order they came in, and ComfyUI keeps that order.
 *
 * **Example** (Refusing a box that ComfyUI would take)
 *
 * ```ts import.meta.vitest
 * import { Schema } from "effect"
 * import { PromptElement } from "effect-comfy/workflow"
 *
 * const isElement = Schema.is(PromptElement.PromptElement)
 *
 * isElement({ type: "obj", bbox: [150, 100, 900, 450], desc: "a white lighthouse" }) // => true
 * // Its bottom is above its top, and then past the edge of the picture.
 * isElement({ type: "obj", bbox: [900, 100, 150, 450], desc: "a white lighthouse" }) // => false
 * isElement({ type: "obj", bbox: [150, 100, 1300, 450], desc: "a white lighthouse" }) // => false
 * ```
 *
 * **Example** (Giving a layout node what goes where)
 *
 * ```ts import.meta.vitest
 * import { Schema } from "effect"
 * import { Graph } from "effect-comfy/graph"
 * import { PromptElement } from "effect-comfy/workflow"
 *
 * const Flux3LayoutPrompt = Graph.node("Flux3LayoutPrompt", {
 *   inputs: { prompt: Graph.string(), element: Graph.link("ARRAY") },
 *   outputs: [["prompt", "STRING"]]
 * })
 * const elements = Schema.Array(PromptElement.PromptElement).make([
 *   { type: "obj", bbox: [150, 100, 900, 450], desc: "a white lighthouse" },
 *   { type: "text", bbox: [50, 500, 200, 950], text: "OPEN DAY", desc: "hand-painted capitals" }
 * ])
 * const { workflow } = Graph.compile({
 *   layout: Flux3LayoutPrompt({ prompt: "A poster of <obj_1> at dusk", element: elements })
 * })
 *
 * workflow["1"]?.inputs["element"] // => { __value__: elements }
 * ```
 *
 * @since 0.0.12
 * @category models
 */
export const PromptElement = Schema.Union([
  // The order of the keys is the one in Ideogram's guide.
  Schema.Struct({ type: Schema.Literal("obj"), bbox, desc, color_palette }),
  Schema.Struct({ type: Schema.Literal("text"), bbox, text, desc, color_palette })
])

/**
 * @since 0.0.12
 * @category models
 */
export type PromptElement = typeof PromptElement.Type
