/** One workflow for each thing that people come to make, for a page without room for all of them. */
import { Schema } from "effect"
import { Task } from "./Collection.ts"

export const Kinds = Schema.Struct({
  /** How many workflows there are in all. */
  all: Schema.Int,
  kinds: Schema.Array(
    Schema.Struct({
      task: Task,
      /** How many more of its kind there are. */
      others: Schema.Int,
      id: Schema.String,
      /** The model it is built around, or its title. */
      name: Schema.String,
      picture: Schema.Struct({ width: Schema.Int, height: Schema.Int })
    })
  )
})
export type Kinds = typeof Kinds.Type
