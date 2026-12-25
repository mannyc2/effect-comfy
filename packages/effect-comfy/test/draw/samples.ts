/**
 * What the tests draw: the sample workflows of `effect-comfy/testing`, with the
 * definitions of their classes.
 */
import { NodeServices } from "@effect/platform-node"
import type * as Scene from "@effect-diagram/scene/Scene"
import { Array, Effect, Layer, Order, pipe, Predicate, Schema, String } from "effect"
import { Samples } from "../../src/testing/index.ts"
import { EditorWorkflow, NodeSpec } from "../../src/workflow/index.ts"
import { Frame, WorkflowImage, WorkflowView } from "../../src/draw/index.ts"
import * as Pen from "../../src/draw/internal/pen.ts"
import * as Typeset from "../../src/draw/internal/typeset.ts"

/** Classes from their definitions, as `/api/object_info` lists them. */
export const specsOf = (info: unknown) =>
  // The definitions are known to decode; a failure there is a broken test, not a result.
  Effect.orDie(
    Effect.map(Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(info), (decoded) => NodeSpec.fromObjectInfo(decoded))
  )

/** The classes of the samples. */
export const specs = specsOf(Samples.objectInfo)

/** ComfyUI 0.48's LoRA stack, cut short: rows of the same three fields. */
export const loraStack = specsOf({
  LoadLoraModel: {
    name: "LoadLoraModel",
    display_name: "Load LoRA (Model)",
    input: {
      required: {
        model: ["MODEL", {}],
        loras: [
          "COMFY_DYNAMICGROUP_V3",
          {
            template: {
              required: {
                lora_name: ["COMBO", { options: ["ink.safetensors", "film_grain.safetensors"] }],
                strength: ["FLOAT", { default: 1, min: -100, max: 100, step: 0.01 }],
                enabled: ["BOOLEAN", { default: true }]
              }
            },
            min: 1,
            max: 3,
            group_name: "LoRA"
          }
        ]
      }
    },
    output: ["MODEL"]
  }
})

/** A LoRA stack that holds these rows. A link feeds the strength of the second. */
export const stackOf = (rows: ReadonlyArray<readonly [name: string, strength: number, enabled: boolean]>) => ({
  links: rows.length > 1 ? [[5, 2, 0, 1, 2, "FLOAT"]] : [],
  nodes: [
    {
      id: 1,
      type: "LoadLoraModel",
      size: [360, 420],
      inputs: [
        { name: "model", type: "MODEL", link: null },
        ...Array.map(rows, (_, row) => ({
          name: `loras.${row}.strength`,
          label: `LoRA #${row + 1} strength`,
          type: "FLOAT",
          widget: { name: `loras.${row}.strength` },
          link: row === 1 ? 5 : null
        }))
      ],
      outputs: [{ name: "MODEL", type: "MODEL", links: null }],
      widgets_values: [rows.length, ...Array.flatten(rows)]
    }
  ]
})

/** A workflow in the editor's format, from what its file holds. */
export const open = (file: unknown) => Effect.orDie(EditorWorkflow.decode(file))

/** What drawing a workflow needs. */
export const Env = WorkflowImage.layer.pipe(Layer.provide(NodeServices.layer))

/** How wide a drawing has a string. */
export const measure = Effect.map(Typeset.measure, (run) => Pen.make(run).width)

/** All that a drawing has on its canvas, without a frame. */
export const drawn = Effect.fnUntraced(function* (view: WorkflowView.WorkflowView, options: WorkflowImage.Options) {
  const { marks } = yield* WorkflowImage.scene(view, { frame: Frame.none, ...options })
  return Array.filter(marks, ({ part }) => part !== "canvas")
})

/** Every line of text that was drawn, in the order it is painted. */
export const linesOf = (marks: ReadonlyArray<Scene.Mark>): ReadonlyArray<string> =>
  Array.flatMap(marks, (mark) =>
    Predicate.isTagged(mark, "Text")
      ? // A drawing keeps a space at the end of a line by making it one that does not break.
        Array.map(mark.lines, (line) => String.replaceAll(line, "\u{a0}", " "))
      : []
  )

/** The texts of the node with this id and the height each is at, in the order they are read. */
export const textsOf = (
  marks: ReadonlyArray<Scene.Mark>,
  id: string
): ReadonlyArray<{ readonly text: string; readonly y: number }> =>
  pipe(
    Array.flatMap(marks, (mark) =>
      mark.part === `node-${id}` && Predicate.isTagged(mark, "Text")
        ? [{ text: Array.join(linesOf([mark]), "\n"), x: mark.x, y: mark.y }]
        : []
    ),
    Array.sortBy(
      Order.mapInput(Order.Number, ({ y }) => Math.round(y)),
      Order.mapInput(Order.Number, ({ x }) => x)
    ),
    Array.map(({ text, y }) => ({ text, y }))
  )

/** Each thing that was drawn, by its text or its fill, and how strongly. */
export const strengths = (marks: ReadonlyArray<Scene.Mark>): ReadonlyArray<readonly [what: string, strength: number]> =>
  Array.map(marks, (mark) => [
    Predicate.isTagged(mark, "Text")
      ? Array.join(mark.lines, "\n")
      : Predicate.isTagged(mark, "Image")
        ? "a picture"
        : `${mark.paint?.fill}`,
    mark.paint?.opacity ?? 1
  ])

/** What the editor shows of a workflow. */
export const viewOf = Effect.fnUntraced(function* (file: unknown, classes: typeof specs = specs) {
  return yield* WorkflowView.make(yield* open(file), yield* classes)
})

/** A number as the classic look writes it. */
export const written = ({ places, value }: { readonly places: number; readonly value: number | string }): string =>
  Predicate.isNumber(value) ? value.toFixed(places) : value

/** The node with this id. */
export const nodeOf = (view: WorkflowView.WorkflowView, id: string) =>
  Effect.orDie(Effect.fromOption(Array.findFirst(view.nodes, (node) => node.id === id)))
