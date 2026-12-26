/**
 * What to offer in place of a value that is not one of an input's choices, for
 * the problems a `Template`, `Graph.validate` and `ComfyPreflight` report.
 */
import { Array, Schema } from "effect"
import { Choice } from "../workflow/NodeSpec.ts"
import * as Closest from "./closest.ts"

// At most this many choices are listed when none is near the value given.
const MAX_LISTED = 10

/** `Template.Choices`, which documents it. */
export const Choices = Schema.TaggedUnion({
  Closest: { choices: Schema.NonEmptyArray(Choice) },
  All: { choices: Schema.Array(Choice) },
  Many: { count: Schema.Int }
})

export type Choices = typeof Choices.Type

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
