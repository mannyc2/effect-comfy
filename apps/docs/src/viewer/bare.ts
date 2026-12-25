/** The drawing of a canvas without what the workflow made. That lies over it, as an element of its own that can change and go places. */
import { Array, Predicate } from "effect"
import { Scene } from "effect-diagram"
import type { Level } from "../data/Doc.ts"

const known = new WeakMap<Level, Scene.Scene>()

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
