/** What there is of a canvas's drawing, in parts that can lie over each other and go places. */
import { Array, Predicate } from "effect"
import { Scene } from "effect-diagram"
import type { Level } from "../data/Doc.ts"
import { nameOn } from "./world.ts"

const known = new WeakMap<Level, Scene.Scene>()

/** Without what the workflow made. That is an element of its own. */
export const bare = (level: Level): Scene.Scene => {
  const { drawing, result } = level
  const scene =
    known.get(level) ??
    (result === undefined
      ? drawing.scene
      : Scene.modify(drawing.scene, ({ marks }) => ({
          marks: Array.filter(marks, (mark) => !(Predicate.isTagged(mark, "Image") && mark.href === result.href))
        })))
  known.set(level, scene)
  return scene
}

const partsOf = (level: Level, ids: ReadonlyArray<string>): ReadonlySet<string> =>
  new Set(Array.map(ids, (id) => `node-${nameOn(level, id)}`))

/** These nodes alone. */
export const only = (level: Level, ids: ReadonlyArray<string>): Scene.Scene => {
  const parts = partsOf(level, ids)
  return Scene.modify(bare(level), ({ marks }) => ({
    marks: Array.filter(marks, ({ part }) => part !== undefined && parts.has(part))
  }))
}

/** What is there beside the nodes: the wires, the groups, and the words that stand for a wire. */
export const between = (level: Level): Scene.Scene => {
  const parts = partsOf(
    level,
    Array.map(level.nodes, ({ id }) => id)
  )
  return Scene.modify(bare(level), ({ marks }) => ({
    marks: Array.filter(marks, ({ part }) => part === undefined || !parts.has(part))
  }))
}
