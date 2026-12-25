/** What the figure starts with: its files of code, and what the build saw of the tests. */
import { Schema } from "effect"
import { Code } from "../../data/Doc.ts"
import { Tries } from "./Tried.ts"

export const Drawn = Schema.Struct({
  tries: Tries,
  test: Code,
  /** The program that is tested, in each of its forms. */
  programs: Schema.Struct({ library: Code, plain: Code })
})
export type Drawn = typeof Drawn.Type
