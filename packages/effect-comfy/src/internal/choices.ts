/** What to offer in place of a value that is not one of an input's choices. */
import { Array } from "effect"
import type { Choice } from "../workflow/NodeSpec.ts"
import { Choices } from "../workflow/WorkflowProblem.ts"
import * as Closest from "./closest.ts"

// At most this many choices are listed when none is near the value given.
const MAX_LISTED = 10

/** The choices to offer for `value`: the nearest, or else all of them or how many. */
export const choicesFor = (value: Choice, options: ReadonlyArray<Choice>): Choices =>
  Array.match(
    Closest.closest(`${value}`, options, (choice) => [`${choice}`]),
    {
      onNonEmpty: (nearest) => Choices.cases.Closest.make({ choices: nearest }),
      onEmpty: () =>
        options.length <= MAX_LISTED
          ? Choices.cases.All.make({ choices: options })
          : Choices.cases.Many.make({ count: options.length })
    }
  )
