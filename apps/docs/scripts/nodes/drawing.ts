/** Draws nodes of any class, connected to nothing, as the editor has them right after someone added them. */
import { Array, Effect, Predicate, Record } from "effect"
import { Scene } from "effect-diagram"
import { Frame, Layout, WorkflowGeometry, WorkflowImage, WorkflowView } from "effect-comfy/draw"
import { EditorWorkflow } from "effect-comfy/workflow"
import type { Specs } from "../../src/engine/code.ts"

const options = { frame: Frame.transparent, layout: Layout.saved }
/** As wide as the editor makes a node with short names. */
const width = 280

const viewOf = Effect.fnUntraced(function* (names: ReadonlyArray<string>, specs: Specs, isFolded: boolean) {
  const prompt = Record.fromEntries(
    Array.map(names, (name, index) => [`${index + 1}`, { class_type: name, inputs: {} }] as const)
  )
  const editor = yield* EditorWorkflow.fromApi(prompt, specs, { nodeIds: "keep", unplaceable: "drop" })
  const placed = {
    ...editor,
    nodes: Array.map(editor.nodes, (node) => ({
      ...node,
      pos: [0, 0],
      size: [width, 60],
      flags: isFolded ? { collapsed: true } : {}
    }))
  }
  return yield* WorkflowView.make(yield* EditorWorkflow.decode(placed), specs)
})

const round = (value: number): number => Math.round(value * 100) / 100

/** The same with no more decimals than can be seen. */
export const rounded = (value: unknown): unknown =>
  Predicate.isNumber(value)
    ? round(value)
    : Array.isArray(value)
      ? Array.map(value, (each) => rounded(each))
      : Predicate.isObject(value)
        ? Record.map(value, (each) => rounded(each))
        : value

/** How wide each is when it is folded, and its title. */
export const foldedNodes = Effect.fnUntraced(function* (specs: Specs) {
  const { nodes } = yield* WorkflowGeometry.make(yield* viewOf(Record.keys(specs), specs, true), options)
  return Array.map(nodes, ({ box, classType: name, title }) => ({ name, title, width: round(box.width) }))
})

/** A node with its corner at 0, 0, and where everything on it is. */
export const openNode = Effect.fnUntraced(function* (name: string, specs: Specs) {
  const view = yield* viewOf([name], specs, false)
  const { nodes, picture } = yield* WorkflowGeometry.make(view, options)
  const { box, inputs, outputs, title, widgets } = yield* Effect.fromOption(Array.head(nodes))
  const scene = Scene.translate(yield* WorkflowImage.scene(view, options), {
    x: -box.x - picture.x,
    y: -box.y - picture.y
  })
  const inside = <P extends { readonly x: number; readonly y: number }>(at: P) => ({
    ...at,
    x: round(at.x - box.x),
    y: round(at.y - box.y)
  })
  return {
    scene: Scene.modify(scene, () => ({ width: box.width, height: box.height, description: title })),
    inputs,
    outputs,
    widgets,
    inside
  }
})
