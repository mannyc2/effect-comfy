/**
 * What two workflows have in common: each node of one with the node of the
 * other that does the same, what those two are set to that differs, and the
 * nodes that only one of them has.
 */
import { Array, Option, Predicate, Record, Schema, String } from "effect"
import { ApiWorkflow, NodeSpec } from "effect-comfy/workflow"
import type { Specs } from "../../engine/code.ts"

/** Which of two workflows has something. */
export const Whose = Schema.Literals(["a", "b", "both"])
export type Whose = typeof Whose.Type

/** An input that isn't the same in both: a value, a link, or nothing on one side. */
export interface Unlike {
  readonly key: string
  readonly a?: unknown
  readonly b?: unknown
  /** It is what someone asks for, such as the prompt, and not how it is made. */
  readonly isAsked: boolean
}

/** One node of the drawing that has both. */
export interface Pair {
  /** Its name there. */
  readonly id: string
  readonly whose: Whose
  readonly classType: string
  /** The ids that the workflows have for it. */
  readonly a?: string
  readonly b?: string
  readonly unlike: ReadonlyArray<Unlike>
}

const lastPart = (key: string): string => key.slice(key.lastIndexOf(".") + 1)

const seeds = ["seed", "noise_seed"]
/** Longer than any name, so it can only be something that someone wrote. */
const prose = 60

const specOf = (specs: Specs, classType: string, key: string) =>
  Option.flatMap(Record.get(specs, classType), ({ inputs }) => Array.findFirst(inputs, ({ name }) => name === key))

export const isAsked = (specs: Specs, classType: string, key: string, value: unknown): boolean =>
  Array.contains(seeds, lastPart(key)) ||
  key === "filename_prefix" ||
  Option.match(specOf(specs, classType, key), {
    onNone: () => Predicate.isString(value) && value.length > prose,
    onSome: ({ spec }) =>
      NodeSpec.InputSpec.guards.String(spec)
        ? spec.multiline
        : NodeSpec.InputSpec.guards.Combo(spec) && spec.upload !== undefined
  })

export const pairsOf = (a: ApiWorkflow.Nodes, b: ApiWorkflow.Nodes, specs: Specs): ReadonlyArray<Pair> => {
  const { added, changed, paired, removed } = ApiWorkflow.diff(a, b)
  const changes = Record.fromEntries(Array.map(changed, (each) => [each.before, each] as const))
  const classIn = (workflow: ApiWorkflow.Nodes, id: string): string =>
    Option.match(Record.get(workflow, id), { onNone: () => "", onSome: ({ class_type: classType }) => classType })
  const pairs: ReadonlyArray<Omit<Pair, "id">> = [
    ...Array.map(paired, ({ after, before }) => {
      const classType = classIn(b, after)
      return {
        whose: "both" as const,
        classType,
        a: before,
        b: after,
        unlike: Option.match(Record.get(changes, before), {
          onNone: () => [],
          onSome: ({ inputs }) =>
            Array.map(inputs, ({ input, ...sides }): Unlike => ({
              key: input,
              ...("before" in sides && { a: sides.before }),
              ...("after" in sides && { b: sides.after }),
              isAsked:
                Option.isNone(ApiWorkflow.followLink(a, sides.before)) &&
                Option.isNone(ApiWorkflow.followLink(b, sides.after)) &&
                isAsked(specs, classType, input, sides.before ?? sides.after)
            }))
        })
      }
    }),
    ...Array.map(removed, (id) => ({ whose: "a" as const, classType: classIn(a, id), a: id, unlike: [] })),
    ...Array.map(added, (id) => ({ whose: "b" as const, classType: classIn(b, id), b: id, unlike: [] }))
  ]
  return Array.map(pairs, (pair, index) => ({ id: `${index + 1}`, ...pair }))
}

/** The names that the drawing has for the nodes of one of the two. */
export const namesIn = (pairs: ReadonlyArray<Pair>, side: "a" | "b"): Readonly<Record<string, string>> =>
  Record.fromEntries(
    Array.getSomes(Array.map(pairs, ({ id, [side]: own }) => Option.map(Option.fromUndefinedOr(own), (each) => [each, id] as const)))
  )

/** A workflow whose nodes go by the names of the drawing. */
export const renamed = (
  workflow: ApiWorkflow.Nodes,
  names: Readonly<Record<string, string>>
): ApiWorkflow.Nodes => {
  const nameOf = (id: string) => Option.getOrElse(Record.get(names, id), () => id)
  return Record.fromEntries(
    Array.map(Record.toEntries(workflow), ([id, node]) => [
      nameOf(id),
      {
        ...node,
        inputs: Record.map(node.inputs, (value) =>
          Option.match(ApiWorkflow.followLink(workflow, value), {
            onNone: () => value,
            onSome: (source) => [nameOf(source.id), source.slot]
          })
        )
      }
    ])
  )
}

/** Those that say how it is made. */
export const telling = ({ unlike }: Pair): ReadonlyArray<Unlike> => Array.filter(unlike, (each) => !each.isAsked)
export const asked = ({ unlike }: Pair): ReadonlyArray<Unlike> => Array.filter(unlike, (each) => each.isAsked)

/** What someone would call it: the last part of `sampling_mode.seed`. */
export const spokenKey = (key: string): string => String.replaceAll(lastPart(key), "_", " ")
