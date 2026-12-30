/**
 * ComfyUI's `NodeReplaceManager.apply_replacements`
 * (`app/node_replace_manager.py`, v0.46.4): what `POST /prompt` does to a
 * prompt before it checks it, for each node of a class the server lacks and
 * has a replacement for. `ComfyPreflight` and templates check a workflow, and
 * `FakeComfy` runs one, as it is after this.
 */
import { Array, Effect, Option, Predicate, Record, Result } from "effect"
import { InputMapping, type NodeReplacement, type NodeReplacements } from "../ComfySchema.ts"
import type { ApiNode, ApiWorkflow } from "../workflow/ApiWorkflow.ts"

const replaced = (node: ApiNode, { inputs, newClass }: NodeReplacement): ApiNode => ({
  ...node,
  class_type: newClass,
  inputs: Record.fromEntries(
    Array.filterMap(inputs, (mapping) =>
      InputMapping.guards.SetValue(mapping)
        ? Result.succeed([mapping.input, mapping.value] as const)
        : Result.fromOption(
            Option.map(Record.get(node.inputs, mapping.oldInput), (value) => [mapping.input, value] as const),
            () => undefined
          )
    )
  )
})

// The replacement ComfyUI uses for a class it lacks: the first there is.
export const replacementFor = (replacements: NodeReplacements, classType: string): Option.Option<NodeReplacement> =>
  Option.flatMap(Record.get(replacements, classType), (all) => Array.head(all))

/**
 * `workflow` with each node of a class the server does not have (`has`)
 * replaced as `replacementFor` says, when the server has the new class.
 */
export const replaceNodes = (
  workflow: ApiWorkflow,
  replacements: NodeReplacements,
  has: (classType: string) => boolean
): ApiWorkflow => {
  const applied = Record.getSomes(
    Record.map(workflow, (node) =>
      has(node.class_type)
        ? Option.none()
        : Option.filter(replacementFor(replacements, node.class_type), ({ newClass }) => has(newClass))
    )
  )
  if (Record.isEmptyReadonlyRecord(applied)) {
    return workflow
  }
  // A link to a replaced node takes the new index of the output it named.
  const relinked = (value: unknown): unknown => {
    if (!Array.isArray(value) || value.length !== 2) {
      return value
    }
    const [source, slot] = value
    const output = Predicate.isString(source)
      ? Option.flatMap(Record.get(applied, source), ({ outputs }) =>
          Array.findLast(outputs, ({ oldIndex }) => oldIndex === slot)
        )
      : Option.none()
    return Option.match(output, { onNone: () => value, onSome: ({ newIndex }) => [source, newIndex] })
  }
  return Record.map(workflow, (old, id) => {
    const node = Option.match(Record.get(applied, id), {
      onNone: () => old,
      onSome: (replacement) => replaced(old, replacement)
    })
    return { ...node, inputs: Record.map(node.inputs, (input) => relinked(input)) }
  })
}

/** Where the classes a workflow names are looked up. */
export interface Lookup<A, E, R> {
  /** What there is to know of each of these classes that the server has, by class. */
  readonly classes: (classTypes: ReadonlyArray<string>) => Effect.Effect<Readonly<Record<string, A>>, E, R>
  readonly replacements: Effect.Effect<NodeReplacements, E, R>
}

/**
 * Looks up `classTypes`, and for those the server lacks the classes it puts in
 * their place (`newClasses`, by the old one). `replace` makes a workflow of
 * `classTypes` the one ComfyUI checks. The replacements are asked for only when
 * a class is missing.
 */
export const lookUp = Effect.fnUntraced(function* <A, E, R>(
  classTypes: ReadonlyArray<string>,
  lookup: Lookup<A, E, R>
): Effect.fn.Return<
  {
    readonly classes: Readonly<Record<string, A>>
    readonly newClasses: Readonly<Record<string, string>>
    readonly replace: (workflow: ApiWorkflow) => ApiWorkflow
  },
  E,
  R
> {
  const own = yield* lookup.classes(classTypes)
  const lacking = Array.filter(classTypes, (classType) => !Record.has(own, classType))
  if (Array.isReadonlyArrayEmpty(lacking)) {
    return { classes: own, newClasses: {}, replace: (workflow) => workflow }
  }
  const replacements = yield* lookup.replacements
  const offered = Record.getSomes(
    Record.fromIterableWith(lacking, (classType) => [
      classType,
      Option.map(replacementFor(replacements, classType), ({ newClass }) => newClass)
    ])
  )
  const others = Array.difference(Array.dedupe(Record.values(offered)), classTypes)
  const classes = { ...own, ...(yield* lookup.classes(others)) }
  return {
    classes,
    newClasses: Record.filter(offered, (newClass) => Record.has(classes, newClass)),
    replace: (workflow) => replaceNodes(workflow, replacements, (classType) => Record.has(classes, classType))
  }
})
