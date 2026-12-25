/** What a `ComfyMathExpression` comes to, such as `floor(a * b + 1)`, if it only does sums. */
import { Array, Option, Record } from "effect"

const functions: Readonly<Record<string, (...values: ReadonlyArray<number>) => number>> = {
  floor: (value = 0) => Math.floor(value),
  ceil: (value = 0) => Math.ceil(value),
  int: (value = 0) => Math.trunc(value),
  round: (value = 0) => Math.round(value),
  abs: (value = 0) => Math.abs(value),
  min: (...values) => Math.min(...values),
  max: (...values) => Math.max(...values)
}

const signs: Readonly<Record<string, readonly [binds: number, work: (one: number, other: number) => number]>> = {
  "+": [1, (one, other) => one + other],
  "-": [1, (one, other) => one - other],
  "*": [2, (one, other) => one * other],
  "/": [2, (one, other) => one / other],
  "//": [2, (one, other) => Math.floor(one / other)],
  "%": [2, (one, other) => one - other * Math.floor(one / other)],
  "**": [4, (one, other) => one ** other]
}

const words = /\s*(\d+\.?\d*|\.\d+|[a-z_]\w*|\*\*|\/\/|[-+*/%(),])/giy

/** A part of the text that is read, and where the next one begins. */
type Read = Option.Option<readonly [value: number, next: number]>

export const worked = (expression: string, values: Readonly<Record<string, number>>): Option.Option<number> => {
  const found = Array.fromIterable(expression.trim().matchAll(words))
  // One with a comparison or a condition has more in it than these words.
  if (Array.join(Array.map(found, ([all]) => all), "").length !== expression.trim().length) {
    return Option.none()
  }
  const read = Array.map(found, ([, word = ""]) => word)
  const is = (at: number, word: string): boolean => read[at] === word

  const given = (at: number, all: ReadonlyArray<number>): Option.Option<readonly [ReadonlyArray<number>, number]> =>
    Option.flatMap(sum(at, 0), ([value, next]) =>
      is(next, ",") ? given(next + 1, [...all, value]) : is(next, ")") ? Option.some([[...all, value], next + 1]) : Option.none()
    )

  const single = (at: number): Read => {
    const word = read[at] ?? ""
    if (word === "-") {
      return Option.map(sum(at + 1, 3), ([value, next]) => [-value, next])
    }
    if (word === "(") {
      return Option.flatMap(sum(at + 1, 0), ([value, next]) => (is(next, ")") ? Option.some([value, next + 1]) : Option.none()))
    }
    if (is(at + 1, "(")) {
      return Option.flatMap(Record.get(functions, word), (work) =>
        Option.map(given(at + 2, []), ([all, next]) => [work(...all), next])
      )
    }
    return Option.map(/^[\d.]/.test(word) ? Option.some(Number(word)) : Record.get(values, word), (value) => [value, at + 1])
  }

  const after = (one: number, at: number, binds: number): Read =>
    Option.match(Option.filter(Record.get(signs, read[at] ?? ""), ([own]) => own > binds), {
      onNone: () => Option.some([one, at]),
      onSome: ([own, work]) => Option.flatMap(sum(at + 1, own), ([other, next]) => after(work(one, other), next, binds))
    })

  /** What comes from here on, as far as it binds more than what was before. */
  const sum = (at: number, binds: number): Read =>
    Option.flatMap(single(at), ([value, next]) => after(value, next, binds))

  return Option.filter(
    Option.flatMap(sum(0, 0), ([value, next]) => (next === read.length ? Option.some(value) : Option.none())),
    (value) => Number.isFinite(value)
  )
}
