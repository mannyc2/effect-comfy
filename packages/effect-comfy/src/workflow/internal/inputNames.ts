/**
 * What the names of a template's inputs mean. An input answers to its
 * address, `<nodeId>.<input>`, to `<title>.<input>`, and to the names the
 * template's settings give it. Names are matched whole, since titles and inputs
 * may contain dots.
 */
import { Array, Option, Record } from "effect"
import type { ApiNode } from "../ApiWorkflow.ts"

/** An input of a workflow's node, whether or not a template can set it. */
export interface Input {
  readonly address: string
  readonly nodeId: string
  readonly classType: string
  readonly input: string
  readonly title?: string | undefined
}

/** The inputs each name can mean: more than one when nodes share a title. */
export type Names = Readonly<Record<string, Array.NonEmptyReadonlyArray<Input>>>

/** The one name that always means one input. */
export const addressOf = (nodeId: string, input: string): string => `${nodeId}.${input}`

// `_meta` is ComfyUI's key, read in this one place.
export const titleOf = ({ _meta: meta }: ApiNode): string | undefined => meta?.title ?? undefined

// `title.input`, which several nodes can share.
const titledName = ({ input, title }: Input): Option.Option<string> =>
  Option.map(Option.fromUndefinedOr(title), (own) => `${own}.${input}`)

/**
 * The names of a workflow's inputs: those its nodes hold, and `parameters`,
 * which also have the optional ones it leaves out. An address means its own
 * input, whatever else would have that name: with a node 2 there, a node
 * titled `2` gives no `2.text`.
 */
export const make = (
  nodes: Readonly<Record<string, ApiNode>>,
  parameters: ReadonlyArray<Input & { readonly names: ReadonlyArray<string> }>
): Names => {
  const held = Array.flatMap(Record.toEntries(nodes), ([nodeId, node]) =>
    Array.map(Record.keys(node.inputs), (input): Input => ({
      address: addressOf(nodeId, input),
      nodeId,
      classType: node.class_type,
      input,
      title: titleOf(node)
    }))
  )
  const byAddress = Record.fromIterableWith([...held, ...parameters], (each) => [each.address, Array.of(each)])
  const titled = Array.flatMap(Array.flatten(Record.values(byAddress)), (each) =>
    Array.map(Option.toArray(titledName(each)), (name) => ({ name, each }))
  )
  const byTitle = Record.map(
    Array.groupBy(titled, ({ name }) => name),
    (group) => Array.map(group, ({ each }) => each)
  )
  const given = Record.fromEntries(
    Array.flatMap(parameters, (parameter) =>
      Array.map(parameter.names, (name) => [name, Array.of<Input>(parameter)] as const)
    )
  )
  return { ...byTitle, ...given, ...byAddress }
}

/** The `title.input` form of `input`, when it means that input alone. */
export const ownTitledName = (names: Names, input: Input): Option.Option<string> =>
  Option.filter(titledName(input), (name) =>
    Option.exists(
      Record.get(names, name),
      ([first, ...others]) => Array.isReadonlyArrayEmpty(others) && first.address === input.address
    )
  )

/**
 * The one of `parameters` that `name` means, for a caller that has those
 * alone: a name they hold means one input.
 */
export const find = <P extends Input & { readonly names: ReadonlyArray<string> }>(
  parameters: ReadonlyArray<P>,
  name: string
): Option.Option<P> =>
  Option.orElse(
    Array.findFirst(parameters, (parameter) => parameter.address === name),
    () => Array.findFirst(parameters, (parameter) => Array.contains(parameter.names, name))
  )
