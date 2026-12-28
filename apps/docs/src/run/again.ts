/** What ComfyUI runs again after a change: the nodes that it changes, and those that read from them. */
import { Array, Option, Predicate, Record } from "effect"
import type { ApiWorkflow } from "effect-comfy/workflow"
import { lastOf } from "../data/lastOf.ts"

const sourceOf = (value: unknown): Option.Option<string> =>
  Array.isArray(value) && value.length === 2 && Predicate.isString(value[0]) && Predicate.isNumber(value[1])
    ? Option.some(value[0])
    : Option.none()

const kept = (before: ApiWorkflow.ApiWorkflow, after: ApiWorkflow.ApiWorkflow): ReadonlyArray<string> => {
  const known = new Map<string, boolean>()
  const isKept = (id: string): boolean => {
    const answer = known.get(id)
    if (answer !== undefined) {
      return answer
    }
    // A node that leads back to itself doesn't run at all.
    known.set(id, true)
    const same = Option.exists(
      Option.all({ was: Record.get(before, id), is: Record.get(after, id) }),
      ({ is, was }) =>
        is.class_type === was.class_type &&
        Array.every(Record.toEntries(is.inputs), ([key, value]) =>
          Option.match(sourceOf(value), {
            onNone: () => Option.contains(Record.get(was.inputs, key), value),
            onSome: (source) => isKept(source)
          })
        )
    )
    known.set(id, same)
    return same
  }
  return Array.filter(Record.keys(after), (id) => isKept(id))
}

/** The nodes that ComfyUI doesn't run again when `after` comes after `before`. The changes only set values. */
export const keptOf = lastOf((before: ApiWorkflow.ApiWorkflow, after: ApiWorkflow.ApiWorkflow) => kept(before, after))
