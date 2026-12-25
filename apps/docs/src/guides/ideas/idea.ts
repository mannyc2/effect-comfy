/** The idea of a guide as a drawing that can play: a few steps, and effect-diagram finds the way from one to the next. */
import { Array, Function, Option, Predicate } from "effect"
import { Curve, Motion, Scene } from "effect-diagram"
import { laid } from "./laid.ts"
import { type Mark, type Marks, stage } from "../../diagram/shapes.ts"

interface Step {
  readonly scene: Scene.Scene
  readonly takes: number
  readonly stays: number
}

export interface Idea {
  readonly width: number
  readonly height: number
  /** What it looks like when nothing moves, which has all of it. */
  readonly rest: Scene.Scene
  readonly steps: Array.NonEmptyReadonlyArray<Step>
}

/** How long the way to a step takes, and how long it stays there. */
export type Beat = number | readonly [takes: number, stays: number]

export const idea = (
  title: string,
  size: { readonly width: number; readonly height: number },
  /** One for each step. The last step is what is there at rest. */
  beats: Array.NonEmptyReadonlyArray<Beat>,
  draw: (step: number) => Marks
): Idea => {
  const steps = Array.map(beats, (beat, step) => ({
    scene: stage(size, title, draw(step)),
    takes: Predicate.isNumber(beat) ? beat : beat[0],
    stays: Predicate.isNumber(beat) ? 0 : beat[1]
  }))
  return { ...size, steps, rest: laid(Array.lastNonEmpty(steps).scene) }
}

const isGone = ({ paint }: Mark): boolean => paint?.opacity === 0

/** The next step, but with what is gone by then still where it was: it fades there, and doesn't fly off. */
const fading = (from: Scene.Scene, to: Scene.Scene): Scene.Scene => {
  const before = new Map(Array.map(from.marks, (mark) => [mark.id, mark] as const))
  return Scene.modify(to, ({ marks }) => ({
    marks: Array.map(marks, (mark): Mark => {
      const known = isGone(mark) ? before.get(mark.id) : undefined
      return known === undefined ? mark : { ...known, paint: { ...known.paint, opacity: 0 } }
    })
  }))
}

/** Only for an idea that plays, since finding the ways takes a while. */
const played = Function.memoize(({ steps }: Idea) =>
  Motion.gen(function* () {
    yield* Motion.show(Array.lastNonEmpty(steps).scene)
    for (const [index, { scene, stays, takes }] of steps.entries()) {
      const { scene: before } = Option.getOrElse(Array.get(steps, index - 1), () => Array.lastNonEmpty(steps))
      yield* Motion.show(fading(before, scene), { transition: { duration: takes, curve: Curve.easeInOut } })
      yield* Motion.show(scene)
      yield* Motion.hold(stays)
    }
  })
)

export const durationOf = (self: Idea): number => played(self).durationMs

/** What it looks like so long after it started. It starts and ends at rest. */
export const momentOf = (self: Idea, ms: number): Scene.Scene => laid(played(self).sample(ms))
