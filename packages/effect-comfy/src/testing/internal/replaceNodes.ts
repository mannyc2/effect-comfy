/**
 * ComfyUI's `NodeReplaceManager.apply_replacements`
 * (`app/node_replace_manager.py`, v0.46.4): what `POST /prompt` does to a
 * prompt before it checks it, for each node of a class the server lacks and
 * has a replacement for.
 */
import { Array, Option, Predicate, Record, Result, Schema } from "effect"
import { InputMapping, type NodeReplacement } from "../../ComfySchema.ts"
import * as Wire from "../../internal/wire.ts"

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

/**
 * `workflow` with each node of a class not among `classes` replaced as
 * `replacements` (a `GET /node_replacements` answer) says, by its class's
 * first replacement, when the server has the new class.
 */
export const replaceNodes = (
  workflow: Readonly<Record<string, unknown>>,
  replacements: Readonly<Record<string, unknown>>,
  classes: Readonly<Record<string, unknown>>
): Readonly<Record<string, unknown>> => {
  const known = Wire.toNodeReplacements(replacements)
  const applied = Record.filterMap(workflow, (value) =>
    Result.fromOption(
      Option.flatMap(decodeNode(value), (node) =>
        Record.has(classes, node.class_type)
          ? Option.none()
          : Option.map(
              Option.filter(
                Option.flatMap(Record.get(known, node.class_type), (all) => Array.head(all)),
                ({ newClass }) => Record.has(classes, newClass)
              ),
              (replacement) => ({ node, replacement })
            )
      ),
      () => undefined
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
