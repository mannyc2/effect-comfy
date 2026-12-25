/** Scrolls code that is longer than its place to the lines that matter now. The page stays where it is. */
import { Array, Effect, Option, Order, Schema, Stream } from "effect"
import { Component, Mount } from "effect/ui"

/** Where a line is, down from the top of what is in sight. */
interface Span {
  readonly top: number
  readonly bottom: number
  /** Whether the words beside the code name what is in it. */
  readonly isNamed: boolean
}

// A line of what is around them.
const margin = 30

/**
 * How far to scroll for all of some lines to be in sight. Where there is no
 * room for that, to those that the words name, and to as many as fit.
 */
export const wayTo = (spans: ReadonlyArray<Span>, height: number): number => {
  const [first] = spans
  const last = spans[spans.length - 1]
  if (first === undefined || last === undefined) {
    return 0
  }
  const top = first.top - margin
  const bottom = last.bottom + margin
  if (bottom - top <= height) {
    return top < 0 ? top : Math.max(0, bottom - height)
  }
  // A line counts once, however much it printed.
  const seenFrom = (from: number): number =>
    Array.reduce(spans, 0, (sum, each) =>
      each.top >= from && each.bottom <= from + height ? sum + (each.isNamed ? 9 : 1) : sum
    )
  const starts = Array.map(spans, (each) => ({ from: each.top - margin, seen: seenFrom(each.top - margin) }))
  const most = Array.reduce(starts, 0, (seen, each) => Order.max(Order.Number)(seen, each.seen))
  // Of places that show about as much, the first.
  return Option.match(
    Array.findFirst(starts, ({ seen }) => seen >= most * 0.85),
    { onNone: () => top, onSome: ({ from }) => from }
  )
}

const keyOf = (row: HTMLElement): string => row.dataset["row"] ?? ""

const scrollTo = (scroller: HTMLElement, rows: ReadonlyArray<string>, named: ReadonlyArray<string>): void => {
  if (scroller.scrollHeight <= scroller.clientHeight) {
    return
  }
  const start = scroller.getBoundingClientRect().top
  const spans = Array.map(
    Array.filter(Array.fromIterable(scroller.querySelectorAll<HTMLElement>("[data-row]")), (row) =>
      Array.contains(rows, keyOf(row))
    ),
    (row) => {
      const { bottom, top } = row.getBoundingClientRect()
      return { top: top - start, bottom: bottom - start, isNamed: Array.contains(named, keyOf(row)) }
    }
  )
  const by = wayTo(spans, scroller.clientHeight)
  if (by !== 0) {
    const isStill = matchMedia("(prefers-reduced-motion: reduce)").matches
    scroller.scrollBy({ top: by, behavior: isStill ? "instant" : "smooth" })
  }
}

export const KeepInSight = Mount.make(
  "KeepInSight",
  { args: { rows: Schema.Array(Schema.String), named: Schema.Array(Schema.String) } },
  (scroller: HTMLElement, _, changes) =>
    Stream.runForEach(changes, ({ named, rows }) =>
      // Lines that have just come are as high as they will be a moment later.
      Effect.andThen(
        Effect.sleep("60 millis"),
        Effect.sync(() => scrollTo(scroller, rows, named))
      )
    ).pipe(Effect.as(Component.noop))
)
