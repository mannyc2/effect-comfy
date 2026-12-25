/** Where a call is, from what was seen of it so far. */
import { Array, Option } from "effect"
import { type Picture, Seen } from "./Seen.ts"
import type { Values } from "./wishes.ts"

export interface Story {
  readonly sent: Option.Option<Values>
  /** The node that works now. */
  readonly node: Option.Option<string>
  readonly steps: Option.Option<{ readonly step: number; readonly of: number }>
  readonly picture: Option.Option<Picture>
  readonly failure: Option.Option<string>
}

const nothing: Story = {
  sent: Option.none(),
  node: Option.none(),
  steps: Option.none(),
  picture: Option.none(),
  failure: Option.none()
}

export const storyOf = (seen: ReadonlyArray<Seen>): Story =>
  Array.reduce(seen, nothing, (story, each) =>
    Seen.match(each, {
      Called: ({ sent }): Story => ({ ...story, sent: Option.some(sent) }),
      Worked: ({ node }): Story => ({ ...story, node: Option.some(node) }),
      Stepped: ({ of, step }): Story => ({ ...story, steps: Option.some({ step, of }) }),
      Answered: ({ picture }): Story => ({ ...story, node: Option.none(), picture: Option.some(picture) }),
      Failed: ({ text }): Story => ({ ...story, node: Option.none(), failure: Option.some(text) })
    })
  )

export const isOver = ({ failure, picture }: Story): boolean => Option.isSome(picture) || Option.isSome(failure)
