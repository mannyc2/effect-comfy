/**
 * Blurs the picture behind a window ahead, for a PNG: at an eighth of its size,
 * which leaves nothing out that such a blur would show, and takes a hundredth of
 * the time.
 */
import * as Png from "@effect-diagram/render/Png"
import * as Scene from "@effect-diagram/scene/Scene"
import { Array, Effect, Option, Predicate, Record } from "effect"
import { Base64 } from "effect/encoding"
import { softening } from "./backdrop.ts"

const COARSE = 8

const isBlur = Predicate.isTagged("Blur")

const isImage = Predicate.isTagged("Image")

// What there is to blur: a group with one image in it, and the effect of the group.
const blurredIn = ({ defs, groups = [], marks }: Scene.Scene) =>
  Option.gen(function* () {
    const group = yield* Array.findFirst(groups, ({ effect }) => effect === softening)
    const image = yield* Array.findFirst(marks, (mark): mark is Scene.Image => mark.group === group.id && isImage(mark))
    const blur = yield* Option.filter(Record.get(defs?.effects ?? {}, softening), (effect) => isBlur(effect))
    return { group, image, radius: blur.radius }
  })

/** The scene with an image that is blurred already in place of one that is to be. */
export const softened = Effect.fnUntraced(function* (scene: Scene.Scene) {
  const found = blurredIn(scene)
  if (Option.isNone(found)) {
    return scene
  }
  const { group, image, radius } = found.value
  const small = {
    width: Math.max(1, Math.ceil(scene.width / COARSE)),
    height: Math.max(1, Math.ceil(scene.height / COARSE))
  }
  const [x, y, width, height] = [image.x / COARSE, image.y / COARSE, image.width / COARSE, image.height / COARSE]
  const drawn = yield* Png.write(
    Scene.modify(Scene.empty(small.width, small.height), () => ({
      marks: [{ ...image, x, y, width, height }],
      groups: [group],
      defs: { effects: { [softening]: { _tag: "Blur", radius: radius / COARSE } } }
    })),
    { scale: 1, background: "transparent" }
  )
  const shown: Scene.Image = {
    ...image,
    x: 0,
    y: 0,
    width: small.width * COARSE,
    height: small.height * COARSE,
    href: `data:image/png;base64,${Base64.encode(drawn)}`,
    fit: "fill",
    natural: small
  }
  return Scene.modify(scene, ({ groups = [], marks }) => ({
    groups: Array.map(groups, (each) => (each === group ? { id: group.id } : each)),
    marks: Array.map(marks, (mark) => (mark === image ? shown : mark))
  }))
})
