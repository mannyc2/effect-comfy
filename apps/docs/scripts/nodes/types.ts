/** The types of what nodes take and give. */
import { Array, Option, Record, String } from "effect"
import { ApiWorkflow, NodeSpec } from "effect-comfy/workflow"
import type { Specs } from "../../src/engine/code.ts"

/** What takes or gives anything has one name here, which the library writes in several ways. */
export const plain = (type: string): string => (String.startsWith(type, "COMFY_") ? "*" : type)
export const typesOf = (type: string): ReadonlyArray<string> => String.split(plain(type), ",")
export const fits = (one: string, other: string): boolean =>
  plain(one) !== "*" && plain(other) !== "*" && Array.isArrayNonEmpty(Array.intersection(typesOf(one), typesOf(other)))

export interface Link {
  readonly key: string
  readonly type: string
  readonly isRequired: boolean
  readonly text: string | undefined
}

/** The inputs that only a wire can bring something to, with the first one of a list for all of it. */
export const linksOf = ({ inputs }: NodeSpec.NodeSpec): ReadonlyArray<Link> =>
  Array.getSomes(
    Array.map(inputs, (input) => {
      const { spec } = input
      const one = NodeSpec.InputSpec.guards.Link(spec)
        ? Option.some(input)
        : NodeSpec.InputSpec.guards.Autogrow(spec)
          ? Array.head(NodeSpec.expandedInputs(input, undefined))
          : Option.none()
      return Option.map(
        Option.filter(one, (each) => NodeSpec.InputSpec.guards.Link(each.spec)),
        (each): Link => ({
          key: each.name,
          type: plain(NodeSpec.socketType(each)),
          isRequired: NodeSpec.InputSpec.guards.Autogrow(spec) ? spec.required && spec.min > 0 : input.required,
          text: input.tooltip ?? each.tooltip
        })
      )
    })
  )

export const outputType = (specs: Specs, name: string, output: number): string =>
  Option.match(
    Option.flatMap(Record.get(specs, name), ({ outputs }) => Array.get(outputs, output)),
    { onNone: () => "*", onSome: ({ type }) => plain(type) }
  )

/** What comes out of an output in a workflow, also of one that gives whatever came to its node. */
export const broughtBy = (
  specs: Specs,
  workflow: ApiWorkflow.Nodes,
  { id, slot }: Pick<ApiWorkflow.LinkSource, "id" | "slot">,
  seen: ReadonlyArray<string> = []
): Option.Option<string> =>
  Option.flatMap(Record.get(workflow, id), ({ class_type: name, inputs }) => {
    const type = outputType(specs, name, slot)
    if (type !== "*") {
      return Option.some(type)
    }
    const several = Array.filter(
      Option.match(Record.get(specs, name), { onNone: () => [], onSome: (spec) => linksOf(spec) }),
      (link) => link.type === "*" || typesOf(link.type).length > 1
    )
    return seen.includes(id)
      ? Option.none()
      : Array.findFirst(several, ({ key }) =>
          Option.flatMap(
            Option.flatMap(Record.get(inputs, key), (value) => ApiWorkflow.followLink(workflow, value)),
            (source) => broughtBy(specs, workflow, source, [...seen, id])
          )
        )
  })
