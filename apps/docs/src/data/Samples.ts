/** The code that pages show between their own words, by the name of its file. */
import { Schema } from "effect"
import { Code } from "./Doc.ts"

export const Samples = Schema.Record(Schema.String, Code)
export type Samples = typeof Samples.Type
