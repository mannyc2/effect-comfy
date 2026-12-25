/**
 * Numbers and texts, out of what ComfyUI holds for an output whose class says
 * that it gives one.
 */
import { Match, Option, Record, Result } from "effect"
import { type Kept, type Summary, toNumber } from "./wire.ts"

type Read = (value: Summary) => Option.Option<boolean | number | string>

const isExact = (value: bigint): boolean => value >= Number.MIN_SAFE_INTEGER && value <= Number.MAX_SAFE_INTEGER

// Python has one kind of number where it matters here: a node may give an
// integer for a FLOAT, and a whole FLOAT for an INT.
const readNumber: Read = (value) => {
  if (value.kind === "integer") {
    return isExact(value.integer) ? Option.some(Number(value.integer)) : Option.none()
  }
  return value.kind === "number" ? Option.some(toNumber(value.number)) : Option.none()
}

const readers: Readonly<Record<string, Read>> = {
  INT: readNumber,
  FLOAT: readNumber,
  STRING: (value) => (value.kind === "text" ? Option.some(value.text) : Option.none()),
  BOOLEAN: (value) => (value.kind === "boolean" ? Option.some(value.boolean) : Option.none())
}

/** Whether an output of ComfyUI type `type` is given to the program as a plain value. */
export const isPlain = (type: string): boolean => Record.has(readers, type)

const describe = (value: Summary): string =>
  Match.value(value).pipe(
    Match.discriminatorsExhaustive("kind")({
      text: () => "a text",
      integer: ({ integer }) => `the integer ${integer}, which a number would round`,
      number: () => "a number",
      boolean: () => "a boolean",
      nothing: () => "None",
      other: ({ type }) => `a ${type}`
    })
  )

/** The one plain value an output of `type` gave, or else what it gave, in words. */
export const readPlain = (
  type: string,
  kept: Option.Option<Kept>
): Result.Result<boolean | number | string, string> => {
  const { items, more } = Option.getOrElse(kept, (): Kept => ({ items: [], more: 0 }))
  const count = items.length + more
  const only = items[0]
  if (only === undefined || count > 1) {
    return Result.fail(count === 0 ? "nothing" : `a list of ${count} values`)
  }
  return Result.fromOption(
    Option.flatMap(Record.get(readers, type), (read) => read(only)),
    () => describe(only)
  )
}
