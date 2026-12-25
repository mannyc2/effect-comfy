/** What was seen of a run with each way to choose a server. The build makes the ones that the page starts with. */
import { Schema } from "effect"
import { Seen } from "./Seen.ts"

export const Record = Schema.Struct({ load: Schema.Array(Seen), model: Schema.Array(Seen) })
export type Record = typeof Record.Type
