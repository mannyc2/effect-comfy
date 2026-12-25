/** Two values side by side: what they have in common steps back, and what tells them apart stands out. */
import { Array, Option, Predicate, Schema, String } from "effect"

/** A value in three parts, of which the middle one is what the other hasn't. */
export const Cell = Schema.Struct({ before: Schema.String, own: Schema.String, after: Schema.String })
export type Cell = typeof Cell.Type

/** As many characters as a row of a node has room for. */
const room = 30

const encode = Schema.encodeUnknownSync(Schema.fromJsonString(Schema.Unknown))

const extension = /\.(?:safetensors|sft|gguf|ckpt|pth?|bin|onnx)$/

/** A model, by its file. */
export const isFile = (value: unknown): value is string => Predicate.isString(value) && extension.test(value)

/** As a node shows it: a model without its folder and its ending. */
export const textOf = (value: unknown): string =>
  Predicate.isString(value)
    ? extension.test(value)
      ? value.slice(Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\")) + 1).replace(extension, "")
      : String.replaceAll(value, /\s+/g, " ").trim()
    : Predicate.isBoolean(value)
      ? value
        ? "on"
        : "off"
      : Predicate.isNumber(value)
        ? `${Number.isInteger(value) ? value : Math.round(value * 1e6) / 1e6}`
        : encode(value)

const wordsOf = (text: string): ReadonlyArray<string> => Array.map(Array.fromIterable(text.matchAll(/[a-z0-9.]+|[^a-z0-9.]/gi)), ([word]) => word)

const alike = (one: ReadonlyArray<string>, other: ReadonlyArray<string>): number => {
  const at = one.findIndex((word, index) => word !== other[index])
  return at === -1 ? Math.min(one.length, other.length) : at
}

const startOf = (text: string, most: number): string =>
  text.length <= most ? text : `${text.slice(0, Math.max(0, most - 1)).trimEnd()}…`
const endOf = (text: string, most: number): string =>
  text.length <= most ? text : `…${text.slice(text.length - Math.max(0, most - 1)).trimStart()}`

/** Leaves out what is farthest from the part that counts, where there is no room for all. */
const fitted = ({ after, before, own }: Cell): Cell => {
  if (before.length + own.length + after.length <= room) {
    return { after, before, own }
  }
  const kept = startOf(own, room)
  const spare = room - kept.length
  const ahead = Math.min(before.length, Math.max(Math.floor(spare / 2), spare - after.length))
  return { before: endOf(before, ahead), own: kept, after: startOf(after, spare - ahead) }
}

/** The two values of an input, whole words at a time. */
export const apart = (a: string, b: string): readonly [a: Cell, b: Cell] => {
  const [one, other] = [wordsOf(a), wordsOf(b)]
  const start = alike(one, other)
  const end = alike(Array.reverse(Array.drop(one, start)), Array.reverse(Array.drop(other, start)))
  const cell = (words: ReadonlyArray<string>): Cell =>
    fitted({
      before: Array.join(Array.take(words, start), ""),
      own: Array.join(Array.dropRight(Array.drop(words, start), end), ""),
      after: Array.join(Array.takeRight(words, end), "")
    })
  return [cell(one), cell(other)]
}

/** A value that the other workflow has nothing in place of. */
export const alone = (text: string): Cell => fitted({ before: "", own: text, after: "" })

export const whole = ({ after, before, own }: Cell): string => `${before}${own}${after}`

export const sidesOf = (a: Option.Option<string>, b: Option.Option<string>): { readonly a?: Cell; readonly b?: Cell } =>
  Option.isSome(a) && Option.isSome(b)
    ? (([first, second]) => ({ a: first, b: second }))(apart(a.value, b.value))
    : {
        ...(Option.isSome(a) && { a: alone(a.value) }),
        ...(Option.isSome(b) && { b: alone(b.value) })
      }
