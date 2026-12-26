/**
 * A step as the workflow ComfyUI runs for it:
 *
 *     EffectComfyValue ──▶ the step's nodes ──▶ EffectComfyKeep ──▶ EffectComfyStep
 *
 * The add-on's nodes give the values the step reads and hold the ones it
 * makes. Each `EffectComfyKeep` reads the one before it and `EffectComfyStep`
 * the last, so ComfyUI finds a wrong input anywhere before it runs anything.
 *
 * ComfyUI's cache would keep nodes from running. It gives a node that is equal
 * to one in the last workflow, or in this one, the same outputs without
 * running it, where equal is the same class, with the same inputs, read from
 * equal nodes. So a node that would be equal to another gets an input its
 * class does not have, which ComfyUI counts and does not pass on. A node that
 * reads a held value needs none: the add-on's nodes name the step, and so
 * nothing after them is equal to a node of another step. Only the nodes that
 * need it get it, because a custom node that takes any input, as some switches
 * and loaders do, is passed this one too.
 */
import { Array, Data, Formatter, Option, Order, Record, Result } from "effect"
import { type Call, isOutput, type Output, OutputTypeId } from "../../graph/Graph.ts"
import { dependencyOrder } from "../../internal/dependencyOrder.ts"
import type { ApiNode } from "../../workflow/ApiWorkflow.ts"
import type { ValueNotHeld } from "../SessionError.ts"

/** The add-on's node that gives a value which is held. */
export const valueClass = "EffectComfyValue"
const keepClass = "EffectComfyKeep"
const stepClass = "EffectComfyStep"

/** The classes of the add-on's nodes. */
export const addOnClasses = [valueClass, keepClass, stepClass]

/** Where an output comes from: a node to run, a value the add-on holds, or nowhere this session can reach. */
export type Source = Data.TaggedEnum<{
  Run: { readonly call: Call }
  Held: { readonly value: string }
  Refused: { readonly error: ValueNotHeld }
}>

export const Source = Data.taggedEnum<Source>()

/**
 * What a step is asked for: the outputs of `source` in `slots`, which the
 * add-on then holds. With none, the node only runs.
 */
export interface Target {
  readonly source: Source
  readonly slots: ReadonlyArray<number>
}

/** A step to queue. */
export interface Assembled {
  readonly workflow: Record<string, ApiNode>
  /** The nodes ComfyUI is to run for their own sake: the step's end, and the targets with no outputs to hold. */
  readonly outputs: ReadonlyArray<string>
  /** The id of each target's node, in order. */
  readonly ids: ReadonlyArray<string>
}

/** The name `EffectComfyKeep` holds an output of the step's `target`-th target under. */
export const slotName = (target: number, slot: number): string => `${target}.${slot}`

/** The name the add-on gives a value a step kept. */
export const valueName = (step: string, target: number, slot: number): string => `${step}.${slotName(target, slot)}`

type Link = readonly [node: string, slot: number]
type Input = readonly [name: string, value: unknown]

// ComfyUI reads a node's inputs in the order of their names to compare it.
const byName = Order.mapInput(Order.String, ([name]: Input) => name)

const inputOf = (name: string, link: Option.Option<Link>): ReadonlyArray<Input> =>
  Array.map(Option.toArray(link), (value): Input => [name, value])

/**
 * The workflow of a step called `step`. `sourceOf` says where each output that
 * a node reads comes from.
 */
export const assemble = (
  step: string,
  targets: ReadonlyArray<Target>,
  sourceOf: (output: Output) => Source
): Result.Result<Assembled, ValueNotHeld> => {
  const nodes = new Map<string, ApiNode>()
  const placed = new Map<Call, string>()
  const givers = new Map<string, string>()
  // A node as ComfyUI compares it with the others in the workflow.
  const equals = new Set<string>()
  const refused: Array<ValueNotHeld> = []

  const markOf = (id: string): Input => ["effect_comfy_call", `${step}:${id}`]
  const add = (id: string, classType: string, inputs: ReadonlyArray<Input>, title: string): string => {
    nodes.set(id, { class_type: classType, inputs: Record.fromEntries(inputs), _meta: { title } })
    return id
  }
  const addOurs = (id: string, classType: string, inputs: ReadonlyArray<Input>, title: string): string =>
    add(id, classType, [["step", step], ...inputs], title)

  const callsReadBy = (call: Call): ReadonlyArray<Call> =>
    Array.flatMap(call.inputs, ([, value]) => {
      const source = isOutput(value) ? sourceOf(value) : undefined
      return source !== undefined && Source.$is("Run")(source) ? [source.call] : []
    })
  const placeOne = (call: Call): string => {
    const id = `${placed.size + 1}`
    const inputs = Array.map(call.inputs, ([name, value]): Input => [
      name,
      isOutput(value) ? linkTo(sourceOf(value), value[OutputTypeId].slot) : value
    ])
    const equal = Formatter.format([call.classType, Array.sort(inputs, byName)])
    const alone = !Array.some(call.inputs, ([, value]) => isOutput(value))
    const marked = alone || equals.has(equal) ? Array.append(inputs, markOf(id)) : inputs
    equals.add(equal)
    placed.set(call, id)
    return add(id, call.classType, marked, call.title)
  }
  const place = (call: Call): string => {
    const known = placed.get(call)
    if (known !== undefined) {
      return known
    }
    const sources = dependencyOrder(
      call,
      (each) => callsReadBy(each),
      (each) => placed.has(each)
    )
    for (const source of sources) {
      placeOne(source)
    }
    return placeOne(call)
  }
  const giverOf = (value: string): string => {
    const known = givers.get(value)
    if (known !== undefined) {
      return known
    }
    const id = addOurs(`value-${givers.size + 1}`, valueClass, [["value", value]], "Held value")
    givers.set(value, id)
    return id
  }
  const linkTo = (source: Source, slot: number): Link =>
    Source.$match(source, {
      Run: ({ call }): Link => [place(call), slot],
      Held: ({ value }): Link => [giverOf(value), 0],
      Refused: ({ error }): Link => {
        refused.push(error)
        return ["refused", slot]
      }
    })

  const ids = Array.map(targets, ({ source }) => linkTo(source, 0)[0])
  const wanted = Array.flatMap(targets, ({ slots, source }, target) =>
    Array.map(slots, (slot) => ({ name: slotName(target, slot), value: linkTo(source, slot) }))
  )
  // Each reads the one before it, not what came of it (`rawLink`, in the
  // add-on), so that a node that gives nothing for one output stops no other.
  const last = Array.reduce(wanted, Option.none<Link>(), (before, { name, value }, index) => {
    const inputs: ReadonlyArray<Input> = [["slot", name], ["value", value], ...inputOf("before", before)]
    return Option.some<Link>([addOurs(`keep-${index + 1}`, keepClass, inputs, "Hold value"), 0])
  })
  const end = addOurs("step", stepClass, inputOf("kept", last), "End of step")
  const alone = Array.filter(ids, (_, target) =>
    Option.exists(Array.get(targets, target), ({ slots }) => slots.length === 0)
  )
  return refused[0] === undefined
    ? Result.succeed({
        workflow: Record.fromEntries(nodes),
        outputs: [end, ...alone],
        ids
      })
    : Result.fail(refused[0])
}
