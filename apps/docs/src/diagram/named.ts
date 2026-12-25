/**
 * A drawing of a workflow numbers what it is made of. Here each thing goes by
 * the node or link it is a part of, so that another drawing of the same
 * workflow has the same names for the same things, and one can turn into the
 * other.
 */
import { Array, Option, Order, Record, Predicate, Struct } from "effect"
import { Scene } from "effect-diagram"

/** Tells the first of a name from the second. */
const counted = (): ((name: string) => string) => {
  const seen = new Map<string, number>()
  return (name) => {
    const count = seen.get(name) ?? 0
    seen.set(name, count + 1)
    return `${name}/${count}`
  }
}

/** What a group is there for, which tells it from others around the same parts. */
const kindOf = ({ clip, effect, opacity, transform }: Scene.Group): string =>
  Array.join(
    Array.sort(
      Record.keys(Record.filter({ clip, effect, opacity, transform }, (value) => value !== undefined)),
      Order.String
    ),
    "+"
  )

/** The part that all of a group is of, or the word for one that holds more than that. */
const parted = ({ groups = [], marks }: Scene.Scene): ReadonlyMap<string, string> => {
  const parts = new Map<string, string>()
  const parents = new Map(Array.map(groups, ({ id, parent }) => [id, parent] as const))
  const add = (group: string | undefined, part: string): void => {
    if (group !== undefined) {
      const known = parts.get(group)
      parts.set(group, known === undefined || known === part ? part : "all")
      add(parents.get(group), part)
    }
  }
  for (const { group, id, part = id } of marks) {
    add(group, part)
  }
  return parts
}

export const named = (scene: Scene.Scene): Scene.Scene => {
  const parts = parted(scene)
  const names = new Map<string, string>()
  const groupName = counted()
  for (const group of scene.groups ?? []) {
    names.set(group.id, groupName(`${parts.get(group.id) ?? "none"}:${kindOf(group)}`))
  }
  const renamed = (id: string | undefined) => Option.fromUndefinedOr(id === undefined ? undefined : names.get(id))
  const markName = counted()
  return Scene.modify(scene, ({ groups = [], marks }) => ({
    groups: Array.map(groups, (group) => ({
      ...group,
      id: names.get(group.id) ?? group.id,
      ...Record.getSomes({ parent: renamed(group.parent) })
    })),
    marks: Array.map(marks, (mark) => ({
      ...mark,
      id: markName(
        Array.join(
          [
            mark.part ?? "",
            mark.role,
            Struct.get(mark, "_tag"),
            Predicate.isTagged(mark, "Text") ? Array.join(mark.lines, " ") : ""
          ],
          ":"
        )
      ),
      ...Record.getSomes({ group: renamed(mark.group) })
    }))
  }))
}
