/** Values that someone set to something else than the recipe has. */
import { Array, Option, Record, Schema } from "effect"
import type { ApiWorkflow } from "effect-comfy/workflow"
import { type Key, Value } from "../data/Doc.ts"

/** New values by the id of the node and the key of the input. */
export const Changes = Schema.Record(Schema.String, Schema.Record(Schema.String, Value))
export type Changes = typeof Changes.Type

export const none: Changes = {}

/** The workflow with them. */
export const changed = (workflow: ApiWorkflow.ApiWorkflow, changes: Changes): ApiWorkflow.ApiWorkflow =>
  Record.isEmptyRecord(changes)
    ? workflow
    : Record.map(workflow, (node, id) =>
        Option.match(Record.get(changes, id), {
          onNone: () => node,
          onSome: (values) => ({ ...node, inputs: { ...node.inputs, ...values } })
        })
      )

export const changeOf = (changes: Changes, { key, node }: Key): Option.Option<Value> =>
  Option.flatMap(Record.get(changes, node), (values) => Record.get(values, key))

/** Without what was set here. */
export const without = (changes: Changes, keys: ReadonlyArray<Key>): Changes =>
  Record.filter(
    Record.map(changes, (values, node) =>
      Record.filter(values, (_, key) => !Array.some(keys, (each) => each.node === node && each.key === key))
    ),
    (values) => !Record.isEmptyRecord(values)
  )

/** With a value for each of these. One that the recipe has already is no change. */
export const withValue = (
  changes: Changes,
  workflow: ApiWorkflow.ApiWorkflow,
  keys: ReadonlyArray<Key>,
  value: Value
): Changes =>
  Array.reduce(keys, without(changes, keys), (all, { key, node }) =>
    Option.exists(
      Option.flatMap(Record.get(workflow, node), ({ inputs }) => Record.get(inputs, key)),
      (own) => own === value
    )
      ? all
      : {
          ...all,
          [node]: {
            ...Option.getOrElse(Record.get(all, node), () => ({})),
            [key]: value
          }
        }
  )
