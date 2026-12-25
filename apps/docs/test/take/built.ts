/** Runs a function that the page wrote, over the node module that `comfy codegen` writes. */
import { Array, Effect, Hash, Option, Order, Predicate, Record, Schema, String } from "effect"
import { NodeCodegen } from "effect-comfy/graph"
import { ApiWorkflow, type NodeSpec } from "effect-comfy/workflow"
import { Original } from "../../src/data/Original.ts"
import { textOf } from "./data.ts"

const decodeOriginal = Schema.decodeUnknownEffect(Schema.fromJsonString(Original))

/** The workflow of a page as its file has it, and ComfyUI's definitions of its classes. */
export const originalOf = (id: string) => Effect.flatMap(textOf(`${id}.open`), (text) => decodeOriginal(text))

const library = new URL("../../../../packages/effect-comfy/src/graph/index.ts", import.meta.url).href
const dataUrl = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`

export const nodesFor = (specs: Readonly<Record<string, NodeSpec.NodeSpec>>) =>
  dataUrl(NodeCodegen.generate(specs, { importFrom: library }).source)

const Built = Schema.Struct({ workflow: ApiWorkflow.Nodes })
const isFunction = (value: unknown): value is (inputs: unknown) => unknown => Predicate.isFunction(value)

/** What the function gives for some inputs. All that TypeScript adds to it is what its inputs are. */
export const built = (source: string, name: string, nodes: string, inputs: Readonly<Record<string, unknown>>) => {
  const plain = String.replaceAll(
    source,
    /^export const (\w+) = \((?:(\w+): \{\n[\s\S]*?\n\})?\) => \{$/gm,
    "export const $1 = ($2) => {"
  )
  const module = String.replace(String.replace(plain, "effect-comfy/graph", library), "./nodes.ts", nodes)
  return Effect.promise((): Promise<unknown> => import(/* @vite-ignore */ dataUrl(module))).pipe(
    Effect.map((loaded) => (Predicate.isObject(loaded) ? Record.get(loaded, name) : Option.none())),
    Effect.flatMap((made) =>
      Option.isSome(made) && isFunction(made.value) ? Effect.succeed(made.value(inputs)) : Effect.die(`no ${name}`)
    ),
    Effect.flatMap((made) => Schema.decodeUnknownEffect(Built)(made)),
    Effect.map(({ workflow }) => workflow)
  )
}

/**
 * Without the inputs that a class sends though the file has none for it, as
 * one from before the class had that input: ComfyUI fills in the same value.
 */
export const withoutNew = (
  made: ApiWorkflow.Nodes,
  own: ApiWorkflow.Nodes,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>
): ApiWorkflow.Nodes =>
  Record.map(made, (node) => {
    const same = Array.filter(Record.values(own), (each) => each.class_type === node.class_type)
    const usual = Option.match(Record.get(specs, node.class_type), { onNone: () => [], onSome: ({ inputs }) => inputs })
    return {
      ...node,
      inputs: Record.filter(
        node.inputs,
        (value, key) =>
          Array.some(same, ({ inputs }) => Record.has(inputs, key)) ||
          !Array.some(usual, ({ name, spec }) => name === key && "default" in spec && spec.default === value)
      )
    }
  })

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))
const byName = Order.mapInput(Order.String, ([name]: readonly [string, unknown]) => name)

/** A workflow by what its nodes are, whatever their ids: two that differ in nothing else have the same. */
export const canonical = (workflow: ApiWorkflow.Nodes): ReadonlyArray<string> => {
  const forms = new Map<string, string>()
  const formOf = (id: string): string => {
    const known = forms.get(id)
    if (known !== undefined) {
      return known
    }
    const form = Option.match(Record.get(workflow, id), {
      onNone: () => `no ${id}`,
      onSome: ({ _meta: meta, class_type: classType, inputs }) =>
        encodeJson([
          classType,
          meta?.title ?? null,
          Array.map(Array.sort(Record.toEntries(inputs), byName), ([name, value]) => [
            name,
            Option.match(ApiWorkflow.followLink(workflow, value), {
              onNone: () => value,
              onSome: ({ id: source, slot }) => ["link", Hash.string(formOf(source)), slot]
            })
          ])
        ])
    })
    forms.set(id, form)
    return form
  }
  return Array.sort(
    Array.map(Record.keys(workflow), (id) => formOf(id)),
    Order.String
  )
}
