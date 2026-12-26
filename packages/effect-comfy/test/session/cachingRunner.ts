/**
 * Runs the nodes of a prompt as ComfyUI does, with its cache in front of them:
 * a node equal to one of the last prompt, or of the same one, does not run and
 * gives what that one gave. Two nodes are equal when they are of one class with
 * the same inputs, read from equal nodes.
 */
import { Array, Effect, Formatter, HashMap, Option, Order, Record, Ref, Schema } from "effect"
import { type Given, integer, type NodeError, outputNodes, type Ran, type saved, type Slot, text } from "./nodes.ts"

/** A node as a prompt has it. */
export const Node = Schema.Struct({
  class_type: Schema.String,
  inputs: Schema.Record(Schema.String, Schema.Unknown)
})
export type Workflow = Readonly<Record<string, typeof Node.Type>>

const isLink = Schema.is(Schema.Tuple([Schema.String, Schema.Finite]))
const isNumber = Schema.is(Schema.Finite)

const literal = (value: unknown): Slot => Option.some([isNumber(value) ? integer(value) : text(String(value))])

/** What nodes report, by their ids. */
export type Reports = Readonly<Record<string, typeof saved>>

export const make = Effect.fnUntraced(function* (
  run: (nodeId: string, classType: string, given: Given) => Effect.Effect<Ran, NodeError>
) {
  const cache = yield* Ref.make(HashMap.empty<string, Ran>())

  /** Runs the nodes of `outputs`, and what they read. */
  return Effect.fnUntraced(function* (workflow: Workflow, outputs: ReadonlyArray<string>) {
    const before = yield* Ref.getAndSet(cache, HashMap.empty())
    const reports = yield* Ref.make<Reports>({})

    const visit = (id: string): Effect.Effect<{ readonly key: string; readonly ran: Ran }, NodeError> =>
      Effect.gen(function* () {
        const node = yield* Effect.orDie(Effect.fromOption(Record.get(workflow, id)))
        const inputs = yield* Effect.forEach(
          Array.sort(Record.keys(node.inputs), Order.String),
          Effect.fnUntraced(function* (name) {
            const value = node.inputs[name]
            if (!isLink(value)) {
              return { name, part: value, slot: literal(value) }
            }
            const [from, index] = value
            const { key, ran } = yield* visit(from)
            return { name, part: [key, index], slot: Option.flatten(Array.get(ran.outputs, index)) }
          })
        )
        const key = Formatter.formatJson([node.class_type, Array.map(inputs, ({ name, part }) => [name, part])])
        const slots = Record.fromEntries(Array.map(inputs, ({ name, slot }) => [name, slot] as const))
        const known = Option.orElse(HashMap.get(yield* Ref.get(cache), key), () => HashMap.get(before, key))
        const ran = yield* Option.match(known, {
          onNone: () => run(id, node.class_type, (name) => Option.flatten(Record.get(slots, name))),
          onSome: (same) => Effect.succeed(same)
        })
        yield* Ref.update(cache, (all) => HashMap.set(all, key, ran))
        if (Option.isSome(ran.report)) {
          const { value } = ran.report
          yield* Ref.update(reports, (all) => Record.set(all, id, value))
        }
        return { key, ran }
      })

    yield* Effect.forEach(
      Array.filter(outputs, (id) =>
        Option.exists(Record.get(workflow, id), (node) => Array.contains(outputNodes, node.class_type))
      ),
      (id) => visit(id)
    )
    return yield* Ref.get(reports)
  })
})
