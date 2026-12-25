/** How far a prompt is at a moment of a run, for the graph of its workflow. */
import { Array, Option } from "effect"
import type { Turn } from "../run/Recording.ts"
import { Output } from "./Output.ts"

const { Ended, Stepped, Took, Worked } = Output.guards

export interface Shown {
  /** Left out once the prompt is done. */
  readonly turn: Turn | undefined
  /** The picture that this prompt gives. */
  readonly picture: string
}

/** Of the prompt that was the last to start by then, unless the program was stopped before that was done. */
export const shownAt = (outputs: ReadonlyArray<Output>, until: number): Option.Option<Shown> => {
  const past = Array.filter(outputs, ({ at }) => at <= until)
  const last = Array.findLast(past, (each) => Took(each))
  return Option.flatMap(last, ({ kept, picture, prompt }) => {
    const works = Array.filter(
      Array.filter(past, (each) => Worked(each)),
      (each) => each.prompt === prompt
    )
    const [work] = Array.takeRight(works, 1)
    if (work?.node === undefined) {
      return Option.some({ turn: undefined, picture })
    }
    if (Array.some(past, (each) => Ended(each))) {
      return Option.none()
    }
    const node = work.node.id
    const sampled = Array.last(
      Array.filter(
        Array.filter(past, (each) => Stepped(each)),
        (each) => each.prompt === prompt
      )
    )
    const { step, steps } = Option.getOrElse(
      Option.filter(sampled, ({ at }) => at >= work.at),
      () => ({ step: 0, steps: 0 })
    )
    const done = Array.getSomes(Array.map(works, (each) => Option.fromUndefinedOr(each.node?.id)))
    return Option.some({
      picture,
      turn: {
        done: [...kept, ...Array.filter(done, (id) => id !== node)],
        now: { node, step, steps, share: steps === 0 ? 0 : step / steps, lasts: 0 },
        picture: Option.match(sampled, { onNone: () => 0, onSome: (each) => (0.94 * each.step) / each.steps })
      }
    })
  })
}
