/** Times, values and changes as the page writes them, for people who do not program. */
import { Array, DateTime, Formatter, Match, Predicate, type Schema, String, TextDiff } from "effect"
import type { Change, RunStatus, RunSummary } from "../../src/app/contract/AppSchema.ts"

/** `4.2 s`, `21 s`, `3 min 5 s`, `1 h 12 min`. */
export const duration = (ms: number): string => {
  const seconds = Math.max(0, ms) / 1000
  if (seconds < 9.95) {
    return `${Math.round(seconds * 10) / 10} s`
  }
  const whole = Math.round(seconds)
  if (whole < 60) {
    return `${whole} s`
  }
  return whole < 3600
    ? `${Math.floor(whole / 60)} min ${whole % 60} s`
    : `${Math.floor(whole / 3600)} h ${Math.floor((whole % 3600) / 60)} min`
}

/** When something was, in the reader's own zone and language: the time, and the day unless it is today. */
export const when = (at: number, now: number): string => {
  const time = DateTime.makeUnsafe(at)
  const dayOf = (day: DateTime.DateTime): string => DateTime.formatLocal(day, { dateStyle: "short" })
  return dayOf(time) === dayOf(DateTime.makeUnsafe(now))
    ? DateTime.formatLocal(time, { hour: "numeric", minute: "2-digit" })
    : DateTime.formatLocal(time, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
}

/** What a run is called. One from the terminal has no number. */
export const runName = (run: RunSummary): string => (run.number === undefined ? "This run" : `Run ${run.number}`)

const statusWords: { readonly [Status in RunStatus]: string } = {
  sending: "Sending",
  queued: "Waiting",
  running: "Running",
  succeeded: "Done",
  failed: "Failed",
  interrupted: "Interrupted",
  stopped: "Stopped",
  refused: "Not accepted",
  unanswered: "No answer",
  lost: "Lost"
}

export const statusText = (status: RunStatus): string => statusWords[status]

export const valueText = (value: Schema.Json | undefined): string => {
  if (value === undefined || value === null) {
    return "nothing"
  }
  if (Predicate.isBoolean(value)) {
    return value ? "on" : "off"
  }
  if (Predicate.isString(value)) {
    return String.isEmpty(value) ? "empty" : value
  }
  return Predicate.isNumber(value) ? `${value}` : Formatter.format(value)
}

/** A part of a text that was changed: in both, only in the old one, or only in the new one. */
export interface Piece {
  readonly kind: "same" | "gone" | "new"
  readonly text: string
}

// Also after a comma, since prompts are often lists without spaces.
const wordsOf = (text: string): ReadonlyArray<string> =>
  Array.filter(String.split(text, /\s+|(?<=,)/), (word) => String.isNonEmpty(word))

// How many words that stayed are kept on each side of a difference.
const near = 3

const cut = (words: ReadonlyArray<string>, isFirst: boolean, isLast: boolean): string => {
  const start = isFirst ? [] : Array.take(words, near)
  const end = isLast ? [] : Array.takeRight(words, near)
  return Array.join(words.length > start.length + end.length + 1 ? [...start, "…", ...end] : words, " ")
}

/** What became of a text, word by word. Of what stayed, only the words next to a difference are left. */
export const textChange = (before: string, after: string): ReadonlyArray<Piece> => {
  // The limit keeps two long prompts with nothing in common from taking a second.
  const edits = TextDiff.diff(wordsOf(before), wordsOf(after), { maxEdits: 400 })
  if (Array.every(edits, (edit) => Predicate.isTagged(edit, "Equal"))) {
    // Only spaces or line breaks differ.
    return [
      { kind: "gone", text: before },
      { kind: "new", text: after }
    ]
  }
  return Array.map(
    edits,
    (edit, index): Piece =>
      Match.valueTags(edit, {
        Equal: ({ items }): Piece => ({ kind: "same", text: cut(items, index === 0, index === edits.length - 1) }),
        Delete: ({ items }): Piece => ({ kind: "gone", text: Array.join(items, " ") }),
        Insert: ({ items }): Piece => ({ kind: "new", text: Array.join(items, " ") })
      })
  )
}

// The end stays too: it tells two model files apart as often as the start does.
const clipped = (text: string, most: number): string =>
  text.length <= most ? text : `${String.takeLeft(text, most - 12)}…${String.takeRight(text, 11)}`

/** Whether a value is better compared word by word than as a whole. */
export const isProse = (value: Schema.Json | undefined): value is string =>
  Predicate.isString(value) && wordsOf(value).length > 1

/** A change for the list of runs: `steps 20 → 30`, `another seed`, `text −soft +warm window`. */
export const inFewWords = ({ address, after, before, label: { input } }: Change): string => {
  if (after === undefined) {
    return `without ${input}`
  }
  if (before === undefined) {
    return `${input} ${clipped(valueText(after), 32)}`
  }
  // Which seed it was says nothing to anybody.
  if (String.endsWith(String.toLowerCase(address), "seed")) {
    return `another ${input}`
  }
  if (isProse(before) && isProse(after)) {
    const differing = Array.filter(textChange(before, after), (piece) => piece.kind !== "same")
    const words = Array.map(differing, (piece) => `${piece.kind === "gone" ? "−" : "+"}${piece.text}`)
    return `${input} ${clipped(Array.join(words, " "), 60)}`
  }
  return `${input} ${clipped(valueText(before), 32)} → ${clipped(valueText(after), 32)}`
}
