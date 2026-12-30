/** What ComfyUI's node classes say of their inputs, as much of it as a page shows beside a value. */
import { Array, Option, Record } from "effect"
import { type ApiWorkflow, NodeSpec } from "effect-comfy/workflow"
import type { NodeClass, Setting } from "../data/Doc.ts"
import { isValue } from "../data/isValue.ts"
import type { Specs } from "./code.ts"

// A list of files is that of whoever's server it was recorded from.
const most = 80

const some = <A>(value: A | undefined) => Option.fromUndefinedOr(value)

const settingOf = ({ name, spec }: NodeSpec.InputSlot): Setting =>
  NodeSpec.InputSpec.match(spec, {
    Int: ({ default: usual, max, min, step }): Setting => ({
      key: name,
      type: "INT",
      ...Record.getSomes({ usual: some(usual), min: some(min), max: some(max), step: some(step) })
    }),
    Float: ({ default: usual, max, min, step }): Setting => ({
      key: name,
      type: "FLOAT",
      ...Record.getSomes({ usual: some(usual), min: some(min), max: some(max), step: some(step) })
    }),
    String: ({ default: usual, multiline }): Setting => ({
      key: name,
      type: "STRING",
      ...Record.getSomes({ usual: some(usual) }),
      ...(multiline && { multiline: true as const })
    }),
    Boolean: ({ default: usual }): Setting => ({
      key: name,
      type: "BOOLEAN",
      ...Record.getSomes({ usual: some(usual) })
    }),
    Combo: ({ default: usual, files, options, upload }): Setting => ({
      key: name,
      type: "COMBO",
      ...Record.getSomes({ usual: some(usual) }),
      ...(files !== true &&
        upload === undefined &&
        options.length <= most && { choices: Array.filter(options, (one) => isValue(one)) })
    }),
    DynamicCombo: ({ options }): Setting => ({
      key: name,
      type: "COMBO",
      choices: Array.map(options, ({ key }) => key)
    }),
    Link: ({ types }): Setting => ({ key: name, type: Array.join(types, ",") }),
    DynamicGroup: (): Setting => ({ key: name, type: "rows" }),
    Autogrow: (): Setting => ({ key: name, type: "list" }),
    Dynamic: ({ type }): Setting => ({ key: name, type }),
    Opaque: ({ type }): Setting => ({ key: name, type })
  })

const settingsUnder = (slot: NodeSpec.InputSlot, inputs: Readonly<Record<string, unknown>>): ReadonlyArray<Setting> => [
  settingOf(slot),
  ...Array.flatMap(
    NodeSpec.expandedInputs(
      slot,
      Option.getOrUndefined(Option.filter(Record.get(inputs, slot.name), (one) => isValue(one)))
    ),
    (inner) => settingsUnder(inner, inputs)
  )
]

/** The classes that a workflow uses, each with the inputs that its nodes have. */
export const classesOf = (
  workflow: ApiWorkflow.ApiWorkflow,
  specs: Specs,
  /** Those that nothing but a workflow's file tells of. */
  guessed: ReadonlyArray<string> = []
): Readonly<Record<string, NodeClass>> =>
  Record.map(
    Array.groupBy(Record.values(workflow), ({ class_type: classType }) => classType),
    (nodes, name) =>
      Option.match(Record.get(specs, name), {
        onNone: () => ({ name, category: "", settings: [] }),
        onSome: ({ apiNode, description, displayName, inputs, outputNode }) => ({
          name: displayName,
          category: "",
          ...Record.getSomes({ text: Option.filter(Option.fromUndefinedOr(description), (text) => text !== "") }),
          settings: Array.dedupeWith(
            Array.flatMap(nodes, (node) => Array.flatMap(inputs, (slot) => settingsUnder(slot, node.inputs))),
            (a, b) => a.key === b.key
          ),
          ...(outputNode && { isEnd: true as const }),
          ...(apiNode === true && { isPaid: true as const }),
          ...(Array.contains(guessed, name) && { isGuessed: true as const })
        })
      })
  )
