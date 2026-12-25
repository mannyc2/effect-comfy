/** The node that says most of what a workflow does, for one without a prompt or a model to go by. */
import { Array, Option } from "effect"
import type { Doc } from "../data/Doc.ts"

// Nearly every workflow has these, or they only hand things on.
const common =
  /^(?:Load|Save|Preview|Empty|Show|CLIP|VAE|UNET|Unet|Dual|KSampler|Sampler|BasicGuider|BasicScheduler|RandomNoise|Primitive|Reroute|Note|Markdown|Conditioning|Get|Set|Seed|Checkpoint)/

export const tellingOf = ({ code, levels }: Doc): Option.Option<string> => {
  const nodes = new Map(Array.flatMap(levels, ({ nodes: own }) => Array.map(own, (node) => [node.id, node] as const)))
  const inOrder = Array.getSomes(
    Array.map(code.typescript.statements, ({ node }) => Option.fromUndefinedOr(nodes.get(node)))
  )
  return Option.map(
    Array.findLast(inOrder, ({ classType }) => !common.test(classType)),
    ({ title }) => title
  )
}
