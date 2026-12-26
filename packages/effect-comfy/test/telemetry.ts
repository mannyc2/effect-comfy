/** What a program tells of itself, kept for a test to read: its spans and its log. */
import { assert } from "@effect/vitest"
import { Array, Context, Effect, Logger, Option, Record, References, String, Tracer } from "effect"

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

type Spans = ReadonlyArray<Tracer.NativeSpan>

/** What the handlers say, on the span of the first call of `procedure`, of what it was about. */
export const detailsOf = (spans: Spans, procedure: string): Readonly<Record<string, unknown>> =>
  Option.match(
    Array.findFirst(spans, ({ kind, name }) => name === procedure && kind === "server"),
    {
      onNone: () => assert.fail(`${procedure} has no span`),
      onSome: ({ attributes }) =>
        Record.filter(Record.fromEntries(attributes), (_, key) => String.startsWith(key, "comfy."))
    }
  )

/** The backends that the span of the first call of `procedure` names. */
export const backendsOf = (spans: Spans, procedure: string): unknown => {
  const details = detailsOf(spans, procedure)
  return details["comfy.backends"] ?? details["comfy.backend"]
}
