/**
 * Which node classes workflows link, counted: the table that
 * `bun run node-links:update` writes (`main.ts`).
 */
import { Array, Effect, Option, Order, Record, Result, String } from "effect"
import { ApiWorkflow, EditorWorkflow, NodeSpec } from "../../packages/effect-comfy/src/workflow/index.ts"
import { countedAs, type NodeLinks } from "../../packages/effect-comfy/src/workflow/internal/nodeRanking.ts"

/** What a workflow links: an output of one class, by its number, and an input of another, by its name. */
export type Linked = readonly [before: string, output: number, after: string, input: string]

// One author's habit is no pattern: a link counts once a second source has it.
const fewest = 2

const { Follow, Nothing } = EditorWorkflow.Resolution.cases

const orNothing =
  (resolve: EditorWorkflow.VirtualNode): EditorWorkflow.VirtualNode =>
  (node, slot, graph) => {
    const found = resolve(node, slot, graph)
    return EditorWorkflow.Resolution.guards.Unresolved(found) ? Nothing.make({}) : found
  }

// The nodes that only the editor has. One that leads nowhere, such as a GetNode
// whose SetNode is gone, costs its own link and not the whole workflow.
const virtual: Readonly<Record<string, EditorWorkflow.VirtualNode>> = {
  ...Record.map(EditorWorkflow.builtinVirtualNodes, (resolve) => orNothing(resolve)),
  "Reroute (rgthree)": (node, slot) => Follow.make({ nodeId: node.id, input: slot }),
  "easy getNode": () => Nothing.make({}),
  "easy setNode": () => Nothing.make({})
}

type Nodes = ReadonlyArray<EditorWorkflow.Node>

// Muted and bypassed nodes are examples as well: a template often holds two
// ways to do something, one of them switched off.
const switchedOn = (nodes: Nodes): Nodes => Array.map(nodes, (node) => ({ ...node, mode: 0 }))

// A class for each that the workflow uses, with the inputs that its nodes have,
// all of them links: no server here has the packs' classes. The converter knows
// some of ComfyUI's classes by name and works out what their widgets send,
// which can fail, so each has another name here.
const renamed = (classType: string): string => `=${classType}`
const originalOf = (renamedClass: string): string => String.slice(renamedClass, 1)

const specsOf = (nodes: Nodes): Readonly<Record<string, NodeSpec.NodeSpec>> =>
  Record.map(
    Array.groupBy(nodes, ({ type }) => type),
    (same, classType) => {
      const inputs = Array.flatMap(same, (node) => node.inputs ?? [])
      const optional = Record.fromEntries(Array.map(inputs, ({ name }) => [name, ["*"]] as const))
      return NodeSpec.fromDefinition(renamed(classType), { name: classType, input: { optional }, output: [] })
    }
  )

/**
 * What a workflow links, in its own graph and in its subgraphs: what the prompt
 * links that the editor would send if every node was on. So a link is followed
 * past the nodes that only pass it on, and into and out of subgraphs. None for a
 * workflow that can't be converted, such as one with group nodes.
 */
export const linked = (workflow: EditorWorkflow.EditorWorkflow): Option.Option<ReadonlyArray<Linked>> => {
  const { definitions } = workflow
  const subgraphs = Array.map(definitions?.subgraphs ?? [], (each) => ({ ...each, nodes: switchedOn(each.nodes) }))
  const nodes = switchedOn(workflow.nodes)
  const specs = specsOf([...nodes, ...Array.flatMap(subgraphs, (each) => each.nodes)])
  const prompt = EditorWorkflow.toApi({ ...workflow, nodes, definitions: { ...definitions, subgraphs } }, specs).pipe(
    Effect.provideService(EditorWorkflow.VirtualNodes, virtual),
    Effect.option,
    Effect.runSync
  )
  return Option.map(prompt, (sent) =>
    Array.flatMap(Record.values(sent), ({ class_type, inputs }) =>
      Array.getSomes(
        Array.map(Record.toEntries(inputs), ([name, value]) =>
          Option.map(ApiWorkflow.followLink(sent, value), ({ node, slot }): Linked => [
            originalOf(node.class_type),
            slot,
            originalOf(class_type),
            countedAs(name)
          ])
        )
      )
    )
  )
}

const byName: Order.Order<readonly [name: string, ...rest: ReadonlyArray<unknown>]> = Order.mapInput(
  Order.String,
  ([name]) => name
)

// The links under each name that a column has, in the order of the names.
const under = <A, B>(
  links: ReadonlyArray<A>,
  nameOf: (link: A) => string,
  read: (links: Array.NonEmptyReadonlyArray<A>) => B
): Readonly<Record<string, B>> => {
  const named = Record.toEntries(Array.groupBy(links, (link) => nameOf(link)))
  return Record.fromEntries(
    Array.sort(
      Array.map(named, ([name, own]) => [name, read(own)] as const),
      byName
    )
  )
}

/**
 * In how many sources each output is linked to each input. A source is one
 * template of ComfyUI's, or all the examples of one repository: a pack that
 * ships fifty variants of a workflow counts once.
 */
export const tableOf = (sources: ReadonlyArray<ReadonlyArray<Linked>>): NodeLinks => {
  const byLink = (links: ReadonlyArray<Linked>) =>
    Record.values(Array.groupBy(links, ([before, output, after, input]) => `${before}\n${output}\n${after}\n${input}`))
  const once = Array.flatMap(sources, (links) => Array.map(byLink(links), ([link]) => link))
  const counted = Array.filterMap(byLink(once), ([link, ...others]) =>
    others.length + 1 < fewest ? Result.failVoid : Result.succeed({ link, count: others.length + 1 })
  )
  return under(
    counted,
    ({ link: [before] }) => before,
    (from) =>
      under(
        from,
        ({ link: [, output] }) => `${output}`,
        (given) =>
          under(
            given,
            ({ link: [, , after] }) => after,
            (to) =>
              under(
                to,
                ({ link: [, , , input] }) => input,
                ([{ count }]) => count
              )
          )
      )
  )
}
