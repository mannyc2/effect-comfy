/**
 * ComfyUI's `NodeReplaceManager.apply_replacements`
 * (`app/node_replace_manager.py`, v0.46.4): what `POST /prompt` does to a
 * prompt before it checks it, for each node of a class the server lacks and
 * has a replacement for. `ComfyPreflight` checks a workflow, and `FakeComfy`
 * runs one, as it is after this.
 */
import { Array, Option, Predicate, Record, Result, Schema } from "effect"
import { InputMapping, type NodeReplacement, type NodeReplacements } from "../ComfySchema.ts"

const decodeNode = Schema.decodeUnknownOption(
  Schema.StructWithRest(
    Schema.Struct({ class_type: Schema.String, inputs: Schema.Record(Schema.String, Schema.Unknown) }),
    [Schema.Record(Schema.String, Schema.Unknown)]
  )
)

type Node = NonNullable<Option.Option.Value<ReturnType<typeof decodeNode>>>

const replaced = (node: Node, { inputs, newClass }: NodeReplacement): Node => ({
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

/** The replacement ComfyUI uses for a class it lacks: the first there is. */
export const replacementFor = (replacements: NodeReplacements, classType: string): Option.Option<NodeReplacement> =>
  Option.flatMap(Record.get(replacements, classType), (all) => Array.head(all))

/**
 * `workflow` with each node of a class the server does not have (`has`)
 * replaced as `replacementFor` says, when the server has the new class.
 */
export const replaceNodes = (
  workflow: Readonly<Record<string, unknown>>,
  replacements: NodeReplacements,
  has: (classType: string) => boolean
): Readonly<Record<string, unknown>> => {
  const applied = Record.getSomes(
    Record.map(workflow, (value) =>
      Option.flatMap(decodeNode(value), (node) =>
        has(node.class_type)
          ? Option.none()
          : Option.map(
              Option.filter(replacementFor(replacements, node.class_type), ({ newClass }) => has(newClass)),
              (replacement) => ({ node, replacement })
            )
      )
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
      ? Option.flatMap(Record.get(applied, source), ({ replacement }) =>
          Array.findLast(replacement.outputs, ({ oldIndex }) => oldIndex === slot)
        )
      : Option.none()
    return Option.match(output, { onNone: () => value, onSome: ({ newIndex }) => [source, newIndex] })
  }
  return Record.map(workflow, (value, id) => {
    const node = Option.match(Record.get(applied, id), {
      onNone: () => decodeNode(value),
      onSome: ({ node: old, replacement }) => Option.some(replaced(old, replacement))
    })
    return Option.match(node, {
      onNone: () => value,
      onSome: (each) => ({ ...each, inputs: Record.map(each.inputs, (input) => relinked(input)) })
    })
  })
}
