/**
 * What CPython does with the values ComfyUI reads, for the fake ComfyUI to
 * read them the same way: `int()`, `float()` and `bool()` of what a client
 * sends, `urllib.parse.unquote`, `os.path.abspath` with `commonpath`, the
 * order of `str` values, and `heapq`, which holds ComfyUI's queue.
 */
import { Array, Equivalence, Option, Order, Predicate, Record, Schema, SchemaGetter, String } from "effect"

// The whitespace `int()` and `float()` strip: JavaScript's `\s` without
// U+FEFF, and with U+0085. (`str.isspace` takes U+001C to U+001F too, but
// they are ASCII, which CPython leaves as it is before it strips ASCII's six.)
const space = "[\\t-\\r \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]*"

// Decimal digits of any script, with single underscores between them.
const digits = "\\p{Nd}(?:_?\\p{Nd})*"

const isDecimal = (char: string) => /^\p{Nd}$/u.test(char)

// Unicode encodes each script's decimal digits as a run of ten, 0 to 9, some
// runs right after others, so a digit's value is its distance, mod 10, from
// the first digit of the unbroken stretch it is in.
const digitValue = (codePoint: number, start = codePoint): number =>
  isDecimal(globalThis.String.fromCodePoint(start - 1)) ? digitValue(codePoint, start - 1) : (codePoint - start) % 10

const digitsOf = (text: string): ReadonlyArray<number> =>
  Array.getSomes(
    Array.map(Array.fromIterable(text), (char) =>
      Option.map(
        Option.filter(String.codePointAt(char, 0), () => isDecimal(char)),
        (codePoint) => digitValue(codePoint)
      )
    )
  )

// The text with its digits in ASCII and no underscores, as CPython makes it
// before it converts.
const asAscii = (text: string): string =>
  Array.join(
    Array.map(Array.fromIterable(text), (char) =>
      char === "_"
        ? ""
        : isDecimal(char)
          ? Array.join(
              Array.map(digitsOf(char), (digit) => `${digit}`),
              ""
            )
          : char
    ),
    ""
  )

const decodeInt = Schema.decodeUnknownOption(
  Schema.String.check(
    Schema.isPattern(new RegExp(`^${space}[+-]?${digits}${space}$`, "u")),
    Schema.makeFilter((text: string) => digitsOf(text).length <= 4300 || "at most 4300 digits")
  ).pipe(
    Schema.decodeTo(Schema.Int, {
      decode: SchemaGetter.transform((text: string) => {
        const magnitude = Array.reduce(digitsOf(text), 0, (total, digit) =>
          Math.min(total * 10 + digit, Number.MAX_SAFE_INTEGER)
        )
        return String.includes("-")(text) ? -magnitude : magnitude
      }),
      encode: SchemaGetter.forbidden(() => "only text a client sent is read as Python's int()")
    })
  )
)

/**
 * `int(text)`: decimal digits of any script, with single underscores between
 * them and an optional sign, padded with Python's whitespace. Python converts
 * at most 4300 digits (`sys.get_int_max_str_digits()`) and raises past that.
 * A value past the largest safe integer reads as that integer.
 */
export const int = (text: string): Option.Option<number> => decodeInt(text)

// `float()`'s text: a decimal number, with an optional exponent, or `inf`,
// `infinity` or `nan` in any case.
const floatPattern = new RegExp(
  `^${space}([+-]?)(?:([iI][nN][fF](?:[iI][nN][iI][tT][yY])?)|([nN][aA][nN])|((?:${digits}(?:\\.(?:${digits})?)?|\\.${digits})(?:[eE][+-]?${digits})?))${space}$`,
  "u"
)

const isFloatText = Schema.is(Schema.String.check(Schema.isPattern(floatPattern)))

// The value of text `float()` takes. Past the largest double it is infinite,
// as in Python, which raises only for an `int` that large.
const floatOfText = (text: string): number => {
  const [, sign = "", infinity, nan, decimal = ""] = floatPattern.exec(text) ?? []
  const magnitude = infinity === undefined ? (nan === undefined ? Number(asAscii(decimal)) : Number.NaN) : Infinity
  return sign === "-" ? -magnitude : magnitude
}

/**
 * `float(value)` of a value decoded from JSON: a number, a boolean as 1 or 0,
 * or text Python reads as a float. Python raises for anything else (`None`, a
 * list, a dict) and for other text.
 */
export const float = (value: unknown): Option.Option<number> =>
  Predicate.isBoolean(value)
    ? Option.some(value ? 1 : 0)
    : Predicate.isNumber(value)
      ? Option.some(value)
      : isFloatText(value)
        ? Option.some(floatOfText(value))
        : Option.none()

/**
 * `bool(value)` of a value decoded from JSON: false for `null`, `false`, zero,
 * and an empty string, list or object.
 */
export const truthy = (value: unknown): boolean =>
  Predicate.isString(value) || Array.isArray(value)
    ? value.length > 0
    : Predicate.isNumber(value)
      ? value !== 0
      : Predicate.isObject(value)
        ? Record.size(value) > 0
        : value === true

// `urllib.parse.unquote` decodes each run of ASCII on its own: its escapes as
// UTF-8 bytes (split on them, an escape is every other piece), a bad sequence
// as U+FFFD, as `errors="replace"` does, and a byte order mark kept.
const unquoteAscii = (run: string): string =>
  new TextDecoder("utf-8", { ignoreBOM: true }).decode(
    new Uint8Array(
      Array.flatMap(String.split(run, /(%[0-9A-Fa-f]{2})/u), (piece, i) =>
        i % 2 === 1
          ? [Number.parseInt(String.slice(1)(piece), 16)]
          : Array.getSomes(Array.map(Array.fromIterable(piece), (char) => String.codePointAt(char, 0)))
      )
    )
  )

/**
 * `urllib.parse.unquote(text)`: `%XX` escapes decoded as UTF-8, and a `%` that
 * starts no escape kept. Unlike `decodeURIComponent`, it never fails.
 */
export const unquote = (text: string): string =>
  Array.join(
    // Split on the runs of ASCII, every other piece is one.
    Array.map(String.split(text, /([\0-\x7f]+)/u), (piece, i) => (i % 2 === 1 ? unquoteAscii(piece) : piece)),
    ""
  )

/**
 * The parts of `os.path.abspath(os.path.join(base, path))`, for a `base` given
 * by its parts: a `path` that starts with `/` starts from the root instead, `.`
 * and empty parts go, and `..` drops the part before it, or nothing at the
 * root.
 */
export const resolve = (base: ReadonlyArray<string>, path: string): ReadonlyArray<string> =>
  Array.reduce(String.split(path, "/"), String.startsWith("/")(path) ? [] : base, (parts, part) =>
    part === "" || part === "." ? parts : part === ".." ? Array.dropRight(parts, 1) : Array.append(parts, part)
  )

/**
 * The parts of a path below `root`, when `os.path.commonpath((root, path))` is
 * `root`: the path is the root or inside it.
 */
export const within = (
  root: ReadonlyArray<string>,
  parts: ReadonlyArray<string>
): Option.Option<ReadonlyArray<string>> =>
  Array.makeEquivalence(Equivalence.String)(Array.take(parts, root.length), root)
    ? Option.some(Array.drop(parts, root.length))
    : Option.none()

/**
 * Python's order of `str` values, by code point, where JavaScript's `<`
 * compares UTF-16 code units and so puts characters past U+FFFF before
 * U+E000 to U+FFFF.
 */
export const strOrder: Order.Order<string> = Order.mapInput(Array.makeOrder(Order.Number), (text: string) =>
  Array.getSomes(Array.map(Array.fromIterable(text), (char) => String.codePointAt(char, 0)))
)

/**
 * A heap as Python's `heapq` keeps one in a list, ordered by `lessThan`, as
 * Python's `<` orders its items. The functions follow CPython's
 * `_heapqmodule.c` step by step, so the list comes out as Python's does, not
 * only with the same first item.
 */
export interface Heap<A> {
  readonly items: ReadonlyArray<A>
  readonly lessThan: (a: A, b: A) => boolean
}

const swap = (items: Array<unknown>, i: number, j: number): void => {
  const first = Array.getUnsafe(items, i)
  items[i] = Array.getUnsafe(items, j)
  items[j] = first
}

// Moves the item at `at` up towards `start` while it is less than its parent
// (`siftdown` in CPython).
const siftDown = <A>(items: Array<A>, lessThan: (a: A, b: A) => boolean, start: number, at: number): void => {
  let position = at
  while (position > start) {
    const parent = (position - 1) >> 1
    if (!lessThan(Array.getUnsafe(items, position), Array.getUnsafe(items, parent))) {
      return
    }
    swap(items, parent, position)
    position = parent
  }
}

// Moves the smaller child up until the item at `at` reaches a leaf, then
// moves it back up to its place (`siftup` in CPython). Of two equal children
// it takes the right one, as CPython does.
const siftUp = <A>(items: Array<A>, lessThan: (a: A, b: A) => boolean, at: number): void => {
  const limit = items.length >> 1
  let position = at
  while (position < limit) {
    const left = 2 * position + 1
    const child =
      left + 1 < items.length && !lessThan(Array.getUnsafe(items, left), Array.getUnsafe(items, left + 1))
        ? left + 1
        : left
    swap(items, position, child)
    position = child
  }
  siftDown(items, lessThan, at, position)
}

/** `heapq.heappush`. */
export const push = <A>(heap: Heap<A>, item: A): Heap<A> => {
  const items = [...heap.items, item]
  siftDown(items, heap.lessThan, 0, items.length - 1)
  return { ...heap, items }
}

/** `heapq.heappop`: the least item and the heap without it, or none when the heap is empty. */
export const pop = <A>(heap: Heap<A>): Option.Option<readonly [item: A, rest: Heap<A>]> =>
  Option.map(Array.last(heap.items), (last) => {
    const items = Array.dropRight(heap.items, 1)
    if (!Array.isReadonlyArrayNonEmpty(items)) {
      return [last, { ...heap, items }] as const
    }
    const rest = [last, ...Array.drop(items, 1)]
    siftUp(rest, heap.lessThan, 0)
    return [items[0], { ...heap, items: rest }] as const
  })

/** `heapq.heapify` of a list. */
export const heapify = <A>(heap: Heap<A>): Heap<A> => {
  const items = [...heap.items]
  for (let position = (items.length >> 1) - 1; position >= 0; position--) {
    siftUp(items, heap.lessThan, position)
  }
  return { ...heap, items }
}

/**
 * The heap without its first item, in list order, that `matches`, as
 * ComfyUI's `delete_queue_item` takes it out: `list.pop`, then `heapify`.
 */
export const removeFirst = <A>(heap: Heap<A>, matches: (item: A) => boolean): Heap<A> =>
  Option.match(Array.findFirstIndex(heap.items, matches), {
    onNone: () => heap,
    onSome: (index) => heapify({ ...heap, items: Array.remove(heap.items, index) })
  })
