/**
 * ComfyUI's log entries as it sends them, `{ t, m }`: in a WebSocket `logs`
 * message and in `GET /internal/logs/raw`, whose bodies hold them the same
 * way. The terminal `size` both carry is not read.
 */
import { Schema } from "effect"
import { LogEntry } from "../ComfySchema.ts"

export const RawLogEntries = Schema.Struct({
  entries: Schema.Array(LogEntry.pipe(Schema.encodeKeys({ time: "t", text: "m" })))
})
