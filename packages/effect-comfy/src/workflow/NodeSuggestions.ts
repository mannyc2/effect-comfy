/**
 * What to link to a node: the classes of a server that take one of its
 * outputs, or give what one of its inputs takes, the likeliest first.
 *
 * Hundreds of classes take an `IMAGE`, so the types alone say little. First
 * come the classes that ComfyUI's templates and the examples of popular custom
 * nodes link there, by how many of them do. The rest follow by how often they
 * are linked to any other class, and by what the definitions say. Deprecated
 * classes are left out.
 *
 * Everything here is pure: `NodeSpec.fromObjectInfo` reads the classes from
 * what `GetObjectInfo` answers. To ask a server instead, use `SuggestNodes`.
 *
 * @since 0.0.8
 */
import { Array, Option, Schema } from "effect"
import { nodeLinks } from "./internal/nodeLinks.ts"
import * as NodeRanking from "./internal/nodeRanking.ts"
import type * as NodeSpec from "./NodeSpec.ts"

// -----------------------------------------------------------------------------
// Models
// -----------------------------------------------------------------------------

const suggested = {
  classType: Schema.String,
  displayName: Schema.String,
  apiNode: Schema.optional(Schema.Boolean),
  seen: Schema.Int
}

/**
 * A class that takes an output, and which `input` of it to link. `seen` is how
 * many of ComfyUI's templates and of the custom nodes with examples link this
 * output to this input. With 0 at most one does, and the types say that it
 * fits. `apiNode` marks a partner node, which runs a company's paid API.
 *
 * An input that is part of another has its full name: `images.image0` is the
 * first of a list that grows, and `resize_type.width` is there when
 * `resize_type` holds an option that adds it.
 *
 * @since 0.0.8
 * @category models
 */
export const Target = Schema.Struct({ ...suggested, input: Schema.String })

/**
 * @since 0.0.8
 * @category models
 */
export type Target = typeof Target.Type

/**
 * A class that gives what an input takes, and which `output` of it to link:
 * its name, and `slot`, its number in the API format's links. `seen` and
 * `apiNode` are those of `Target`.
 *
 * @since 0.0.8
 * @category models
 */
export const Source = Schema.Struct({ ...suggested, output: Schema.String, slot: Schema.Int })

/**
 * @since 0.0.8
 * @category models
 */
export type Source = typeof Source.Type

/**
 * What to link to each input and output of a node. An input that an option
 * adds is there only while the option is chosen, and is `required` when one of
 * the options that add it requires it. Two options can add an input of the same
 * name with different types, which is then here twice.
 *
 * @since 0.0.8
 * @category models
 */
export const Suggestions = Schema.Struct({
  inputs: Schema.Array(
    Schema.Struct({ name: Schema.String, type: Schema.String, required: Schema.Boolean, from: Schema.Array(Source) })
  ),
  outputs: Schema.Array(
    Schema.Struct({ name: Schema.String, slot: Schema.Int, type: Schema.String, to: Schema.Array(Target) })
  )
})

/**
 * @since 0.0.8
 * @category models
 */
export type Suggestions = typeof Suggestions.Type

// -----------------------------------------------------------------------------
// Suggesting
// -----------------------------------------------------------------------------

const commonOf = ({ seen, spec }: NodeRanking.Fit<unknown>) => ({
  classType: spec.classType,
  displayName: spec.displayName,
  ...(spec.apiNode === true ? { apiNode: true } : {}),
  seen
})

/**
 * The classes that take an output of `node`, the likeliest first. `slot` is the
 * output's number, as a link in the API format has it, and there are none for
 * an output that the node does not have.
 *
 * **Example** (What can follow a node)
 *
 * ```ts import.meta.vitest
 * import { Array, Option, Record, Schema } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec, NodeSuggestions } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const sampler = Option.getOrThrow(Record.get(specs, "KSampler"))
 *
 * const after = NodeSuggestions.forOutput(specs, sampler, 0)
 *
 * Array.map(Array.take(after, 2), ({ classType, input }) => `${classType}.${input}`) // => ["VAEDecode.samples", "KSampler.latent_image"]
 * ```
 *
 * @since 0.0.8
 * @category suggesting
 */
export const forOutput = (
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>,
  node: NodeSpec.NodeSpec,
  slot: number
): ReadonlyArray<Target> =>
  Option.match(Array.get(NodeRanking.outputsOf(node), slot), {
    onNone: () => [],
    onSome: (output) =>
      Array.map(NodeRanking.takersOf(nodeLinks, specs, node, output), (fit) => ({
        ...commonOf(fit),
        input: fit.slot.name
      }))
  })

/**
 * The classes that give what an input of `node` takes, the likeliest first.
 * There are none for an input that only holds others, such as a list that
 * grows: ask for those that `NodeSpec.expandedInputs` reads from it.
 *
 * **Example** (What can go before a node)
 *
 * ```ts import.meta.vitest
 * import { Array, Option, Record, Schema } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec, NodeSuggestions } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const decode = Option.getOrThrow(Record.get(specs, "VAEDecode"))
 *
 * const before = Array.flatMap(decode.inputs, (input) => NodeSuggestions.forInput(specs, decode, input))
 *
 * Array.map(before, ({ classType, slot }) => `${classType} ${slot}`) // => ["KSampler 0", "EmptyLatentImage 0", "CheckpointLoaderSimple 2"]
 * ```
 *
 * @since 0.0.8
 * @category suggesting
 */
export const forInput = (
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>,
  node: NodeSpec.NodeSpec,
  input: NodeSpec.InputSlot
): ReadonlyArray<Source> =>
  Array.map(NodeRanking.giversOf(nodeLinks, specs, node, input), (fit) => ({
    ...commonOf(fit),
    output: fit.slot.name,
    slot: fit.slot.index
  }))
