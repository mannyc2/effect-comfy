/** What a program tells of itself, kept for a test to read: its spans and its log. */
import { Context, Effect, Logger, References, Tracer } from "effect"

/** A tracer that keeps every span it makes, in the order it made them. */
export const recording = () => {
  const spans: Array<Tracer.NativeSpan> = []
  const tracer = Tracer.make({
    span(options) {
      const span = new Tracer.NativeSpan(options)
      spans.push(span)
      return span
    }
  })
  return { spans, tracer }
}

/** Keeps each line `effect` logs, whatever its level, as `level=… message=…`. */
export const keepingLog = () => {
  const lines: Array<string> = []
  const logger = Logger.map(Logger.formatLogFmt, (line) => {
    lines.push(line)
  })
  const context = Context.make(Logger.CurrentLoggers, new Set([logger])).pipe(
    Context.add(References.MinimumLogLevel, "Trace")
  )
  return { lines, keep: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.provideContext(effect, context) }
}
