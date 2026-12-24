/**
 * Draws what is blurred behind a window ahead, for a PNG: the shadows and the
 * picture, all at once and at half the size. That leaves nothing out that a blur
 * would show, and blurs are most of the time that a PNG takes.
 */
import * as Png from "@effect-diagram/render/Png"
import * as Scene from "@effect-diagram/scene/Scene"
import { Array, Effect, Option, Predicate, Record } from "effect"
import { Base64 } from "effect/encoding"

// A blur of this many pixels hides that there were no more of them.
const LEAST = 1.5

const isBlur = Predicate.isTagged("Blur")

// Whether each mark is blurred, on its own or with its group, and in no other group.
const blurredIn = ({ defs, groups = [] }: Scene.Scene, scale: number): Predicate.Predicate<Scene.Mark> => {
  const isSoft = (name: Scene.Group["effect"]): boolean =>
    Predicate.isString(name) &&
    Option.exists(Record.get(defs?.effects ?? {}, name), (effect) => isBlur(effect) && effect.radius * scale >= LEAST)
  const soft = new Set(
    Array.flatMap(groups, ({ effect, id, parent }) => (parent === undefined && isSoft(effect) ? [id] : []))
  )
  return ({ group, paint }) => (group === undefined ? isSoft(paint?.effect) : soft.has(group))
}

/**
 * The scene with one image in place of the first marks in a row that are blurred,
 * for a PNG that has `scale` pixels to each of its units.
 */
export const softened = Effect.fnUntraced(function* (scene: Scene.Scene, scale: number) {
  const coarse = Math.min(1, scale) / 2
  const isBlurred = blurredIn(scene, coarse)
  const [before, from] = Array.span(scene.marks, (mark) => !isBlurred(mark))
  const [blurred, after] = Array.span(from, (mark) => isBlurred(mark))
  if (!Array.isReadonlyArrayNonEmpty(blurred)) {
    return scene
  }
  const drawn = yield* Png.write(
    Scene.modify(scene, () => ({ marks: blurred })),
    { scale: coarse, background: "transparent" }
  )
  const { height, width } = scene
  const { id, role } = Array.headNonEmpty(blurred)
  const image: Scene.Image = {
    _tag: "Image",
    id,
    role,
    x: 0,
    y: 0,
    width,
    height,
    href: `data:image/png;base64,${Base64.encode(drawn)}`,
    fit: "fill"
  }
  return Scene.modify(scene, () => ({ marks: [...before, image, ...after] }))
})
