/** What `SuggestNodes` answers, from a server's node classes. */
import { Array, Effect, Option, Record, String } from "effect"
import { NodeSlotNotFound } from "../ComfyError.ts"
import { isSocket, outputsOf, socketsOf, typeOf } from "../workflow/internal/nodeRanking.ts"
import * as NodeSpec from "../workflow/NodeSpec.ts"
import * as NodeSuggestions from "../workflow/NodeSuggestions.ts"
import * as Closest from "./closest.ts"

// For each input and output, as many as the editor's own menu offers.
const defaultLimit = 5

const orNotFound = <A>(
  found: ReadonlyArray<A>,
  error: () => NodeSlotNotFound
): Effect.Effect<ReadonlyArray<A>, NodeSlotNotFound> =>
  Array.isReadonlyArrayNonEmpty(found) ? Effect.succeed(found) : Effect.fail(error())

// The options of a DynamicCombo can add inputs of the same name and type, of
// which one option requires what another does not.
const distinct = (slots: ReadonlyArray<NodeSpec.InputSlot>): ReadonlyArray<NodeSpec.InputSlot> =>
  Array.map(
    Record.values(Array.groupBy(slots, (slot) => `${slot.name}\n${NodeSpec.socketType(slot)}`)),
    ([slot, ...others]) => ({ ...slot, required: slot.required || Array.some(others, ({ required }) => required) })
  )

const named = (slots: ReadonlyArray<NodeSpec.InputSlot>, input: string) =>
  Array.filter(slots, ({ name }) => name === input || String.startsWith(name, `${input}.`))

/**
 * What to link to the input and the output that `asked` names. Without either
 * name it answers for every output, and for every input that is a socket: one
 * with a widget has a value already. When `counts` can't be loaded, the types
 * still say what fits, in a worse order.
 */
export const suggestNodes = Effect.fnUntraced(function* (
  info: NodeSpec.ObjectInfo,
  asked: {
    readonly nodeClass: string
    readonly input?: string | undefined
    readonly output?: string | undefined
    readonly localOnly?: boolean | undefined
    readonly limit?: number | undefined
  },
  counts: typeof NodeSuggestions.defaultLinks = NodeSuggestions.defaultLinks
) {
  const { input, nodeClass, output } = asked
  const specs = NodeSpec.fromObjectInfo(info)
  const node = yield* Effect.mapError(
    Effect.fromOption(Record.get(specs, nodeClass)),
    () =>
      new NodeSlotNotFound({
        nodeClass,
        missing: "class",
        choices: Array.map(
          Closest.closest(nodeClass, Record.values(specs), ({ classType, displayName }) => [classType, displayName]),
          ({ classType }) => classType
        )
      })
  )
  const all = output === undefined && input === undefined
  const sockets = distinct(socketsOf(node.inputs))
  const outputs = outputsOf(node)

  const inputsAsked = yield* input === undefined
    ? Effect.succeed(all ? Array.filter(sockets, (slot) => isSocket(slot)) : [])
    : orNotFound(
        // `images` is every input that it holds, `images.image7` one of its copies,
        // and one that takes no link has nothing to suggest.
        Option.getOrElse(
          Array.findFirst(
            [
              () => named(sockets, input),
              () => named(distinct(socketsOf(node.inputs, "every")), input),
              () => Array.filter(node.inputs, ({ name }) => name === input)
            ],
            (find) => Option.liftPredicate(find(), (found) => Array.isReadonlyArrayNonEmpty(found))
          ),
          () => []
        ),
        () =>
          new NodeSlotNotFound({
            nodeClass,
            missing: "input",
            slot: input,
            choices: Array.map(sockets, ({ name }) => name)
          })
      )
  const outputsAsked = yield* output === undefined
    ? Effect.succeed(all ? outputs : [])
    : orNotFound(
        // Several outputs can have one name, which a number tells apart.
        Option.toArray(
          Option.orElse(
            Array.findFirst(outputs, ({ name }) => name === output),
            () => Array.findFirst(outputs, ({ index }) => `${index}` === output)
          )
        ),
        () =>
          new NodeSlotNotFound({
            nodeClass,
            missing: "output",
            slot: output,
            choices: Array.map(outputs, ({ name }) => name)
          })
      )
  const links = yield* Effect.catchTag(counts, "LinksNotLoaded", (error) =>
    Effect.as(Effect.logWarning("SuggestNodes ranks by the types of the nodes alone", error), {})
  )
  const offered = <A extends { readonly apiNode?: boolean | undefined }>(fits: ReadonlyArray<A>) =>
    Array.take(
      asked.localOnly === true ? Array.filter(fits, ({ apiNode }) => apiNode !== true) : fits,
      asked.limit ?? defaultLimit
    )
  return {
    inputs: Array.map(inputsAsked, (slot) => ({
      name: slot.name,
      type: NodeSpec.socketType(slot),
      required: slot.required,
      from: offered(NodeSuggestions.forInput(specs, node, slot, links))
    })),
    outputs: Array.map(outputsAsked, (slot) => ({
      name: slot.name,
      slot: slot.index,
      type: typeOf(slot),
      to: offered(NodeSuggestions.forOutput(specs, node, slot.index, links))
    }))
  } satisfies NodeSuggestions.Suggestions
})
