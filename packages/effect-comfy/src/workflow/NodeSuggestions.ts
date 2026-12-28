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
 * How often they do is in a table of its own (`defaultLinks`), which is loaded
 * when it is asked for. All else here is pure: `NodeSpec.fromObjectInfo` reads
 * the classes from what `GetObjectInfo` answers. To ask a server instead, use
 * `SuggestNodes`.
 *
 * @since 0.0.8
 */
import { Array, Effect, Option, Schema } from "effect"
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

/**
 * How many workflows link an output to an input: by the class that the link
 * comes from, the number of its output, the class that it goes to, and the name
 * of its input.
 *
 * Inputs that are alike in another count as one. After the first dot of a name, a
 * number that ends a part is `0`, and a part of one letter is `a`: links to
 * `images.image3` are those of `images.image0`, and links to `place.x` those of
 * `place.a`. A table with the other names is not found.
 *
 * @since 0.0.13
 * @category models
 */
export type LinkCounts = NodeRanking.NodeLinks

// -----------------------------------------------------------------------------
// Errors
// -----------------------------------------------------------------------------

/**
 * The table of `defaultLinks` could not be loaded: a page's connection dropped,
 * or its site has the file no more. `{}` in its place ranks by the types alone.
 * A browser may remember that the file failed until the page is loaded again, so
 * asking once more need not help.
 *
 * @since 0.0.13
 * @category errors
 */
export class LinksNotLoaded extends Schema.TaggedError<LinksNotLoaded, { readonly brand: unique symbol }>()(
  "LinksNotLoaded",
  { cause: Schema.Defect() }
) {
  /**
   * @since 0.0.13
   */
  override get message(): string {
    return "The table of how often workflows link two nodes could not be loaded"
  }
}

// -----------------------------------------------------------------------------
// Suggesting
// -----------------------------------------------------------------------------

/**
 * How many of ComfyUI's templates, and of 398 much used custom node packs, link
 * an output to an input, for `forOutput` and `forInput` to rank by. A link that
 * only one of them has is left out.
 *
 * It is a file of its own, which a program or a page loads the first time this
 * runs.
 *
 * @since 0.0.13
 * @category suggesting
 */
export const defaultLinks: Effect.Effect<LinkCounts, LinksNotLoaded> = /* @__PURE__ */ Effect.tryPromise({
  try: () => import("./internal/nodeLinks.ts").then(({ nodeLinks }) => nodeLinks),
  catch: (cause) => new LinksNotLoaded({ cause })
})

const commonOf = ({ seen, spec }: NodeRanking.Fit<unknown>) => ({
  classType: spec.classType,
  displayName: spec.displayName,
  ...(spec.apiNode === true ? { apiNode: true } : {}),
  seen
})

/**
 * The classes that take an output of `node`, the likeliest first by `links`:
 * those of `defaultLinks`, or `{}` to go by the types alone. `slot` is the
 * output's number, as a link in the API format has it, and there are none for
 * an output that the node does not have.
 *
 * **Example** (What can follow a node)
 *
 * ```ts import.meta.vitest
 * import { Array, Effect, Option, Record, Schema } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec, NodeSuggestions } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const sampler = Option.getOrThrow(Record.get(specs, "KSampler"))
 * const links = await Effect.runPromise(NodeSuggestions.defaultLinks)
 *
 * const after = NodeSuggestions.forOutput(specs, sampler, 0, links)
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
  slot: number,
  links: LinkCounts
): ReadonlyArray<Target> =>
  Option.match(Array.get(NodeRanking.outputsOf(node), slot), {
    onNone: () => [],
    onSome: (output) =>
      Array.map(NodeRanking.takersOf(links, specs, node, output), (fit) => ({
        ...commonOf(fit),
        input: fit.slot.name
      }))
  })

/**
 * The classes that give what an input of `node` takes, the likeliest first by
 * `links` (see `forOutput`). There are none for an input that only holds others,
 * such as a list that grows: ask for those that `NodeSpec.expandedInputs` reads
 * from it.
 *
 * **Example** (What can go before a node)
 *
 * ```ts import.meta.vitest
 * import { Array, Effect, Option, Record, Schema } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec, NodeSuggestions } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const decode = Option.getOrThrow(Record.get(specs, "VAEDecode"))
 * const links = await Effect.runPromise(NodeSuggestions.defaultLinks)
 *
 * const before = Array.flatMap(decode.inputs, (input) => NodeSuggestions.forInput(specs, decode, input, links))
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
  input: NodeSpec.InputSlot,
  links: LinkCounts
): ReadonlyArray<Source> =>
  Array.map(NodeRanking.giversOf(links, specs, node, input), (fit) => ({
    ...commonOf(fit),
    output: fit.slot.name,
    slot: fit.slot.index
  }))
