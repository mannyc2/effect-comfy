/**
 * What CPython does with the values ComfyUI reads, for the fake ComfyUI to
 * read them the same way: `int()`, `float()` and `bool()` of what a client
 * sends, `str()`, `repr()` and `json.dumps()` of what JSON holds,
 * `urllib.parse`'s `quote` and `unquote`, `os.path.abspath` with `commonpath`,
 * `basename` and `splitext`, the order of `str` values, `heapq`, which holds
 * ComfyUI's queue, `uuid4` and `datetime.isoformat`.
 */
import {
  Array,
  DateTime,
  Effect,
  Equivalence,
  Option,
  Order,
  Predicate,
  Random,
  Record,
  Schema,
  SchemaGetter,
  String
} from "effect"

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
        return String.includes(text, "-") ? -magnitude : magnitude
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

/**
 * Python's `repr` of a float: the shortest digits that read back as it, as
 * JavaScript finds them, in exponent form below 1e-4 and from 1e16 on, with
 * two digits of exponent at least, and with `.0` on a whole number.
 */
export const floatRepr = (value: number): string => {
  if (Number.isNaN(value)) {
    return "nan"
  }
  if (!Number.isFinite(value)) {
    return value > 0 ? "inf" : "-inf"
  }
  const [mantissa, exponent = "0"] = String.split(value.toExponential(), "e")
  const power = Number.parseInt(exponent, 10)
  if (power < -4 || power >= 16) {
    return `${mantissa}e${power < 0 ? "-" : "+"}${String.padStart(`${Math.abs(power)}`, 2, "0")}`
  }
  const fixed = Object.is(value, -0) ? "-0" : `${value}`
  return String.includes(fixed, ".") ? fixed : `${fixed}.0`
}

// Unicode's general categories that Python does not print in a `repr`:
// controls, formats, private use, unassigned, and separators other than a
// space. Surrogates, the last, are found by their code points.
const unprintable = /^[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]$/u

const hex = (codePoint: number, length: number) => String.padStart(codePoint.toString(16), length, "0")

// One character of a `repr` of a str written between `quote`s.
const escaped = (char: string, quote: string): string => {
  const codePoint = Option.getOrElse(String.codePointAt(char, 0), () => 0)
  return char === quote || char === "\\"
    ? `\\${char}`
    : char === "\t"
      ? "\\t"
      : char === "\n"
        ? "\\n"
        : char === "\r"
          ? "\\r"
          : char !== " " && ((codePoint >= 0xd800 && codePoint <= 0xdfff) || unprintable.test(char))
            ? codePoint <= 0xff
              ? `\\x${hex(codePoint, 2)}`
              : codePoint <= 0xffff
                ? `\\u${hex(codePoint, 4)}`
                : `\\U${hex(codePoint, 8)}`
            : char
}

/**
 * `repr(value)` of a value decoded from JSON, as Python writes it: `None`,
 * `True`, an int or a float, a str in quotes, a list or a dict. A number
 * JSON wrote without a fraction is an int to Python, so a whole number is,
 * up to the largest safe integer; -0 is a float.
 */
export const repr = (value: unknown): string => {
  if (value === null || value === undefined) {
    return "None"
  }
  if (Predicate.isBoolean(value)) {
    return value ? "True" : "False"
  }
  if (Predicate.isNumber(value)) {
    return Number.isSafeInteger(value) && !Object.is(value, -0) ? `${value}` : floatRepr(value)
  }
  if (Predicate.isString(value)) {
    // Single quotes, unless the text has one and no double quote.
    const quote = String.includes(value, "'") && !String.includes(value, '"') ? '"' : "'"
    return `${quote}${Array.join(
      Array.map(Array.fromIterable(value), (char) => escaped(char, quote)),
      ""
    )}${quote}`
  }
  if (Array.isArray(value)) {
    return `[${Array.join(
      Array.map(value, (item) => repr(item)),
      ", "
    )}]`
  }
  if (Predicate.isObject(value)) {
    // Python keeps JSON's key order; a parsed object has put integer-like keys first, so it is lost here.
    return `{${Array.join(
      Array.map(Record.toEntries(value), ([key, item]) => `${repr(key)}: ${repr(item)}`),
      ", "
    )}}`
  }
  // JSON holds nothing else; a bigint is an int.
  return Predicate.isBigInt(value) ? `${value}` : "None"
}

/** `str(value)` of a value decoded from JSON: a str as it is, anything else as `repr` writes it. */
export const str = (value: unknown): string => (Predicate.isString(value) ? value : repr(value))

// The escapes `json.dumps` writes for a str's quote, backslash and whitespace.
const jsonEscapes: Readonly<Record<string, string>> = {
  '"': '\\"',
  "\\": "\\\\",
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
  "\b": "\\b",
  "\f": "\\f"
}

// One character of a str as `json.dumps` writes it with `ensure_ascii`:
// printable ASCII as it is, and anything else as `\uXXXX`, for each UTF-16
// unit of it, so a character past U+FFFF takes two.
const jsonCharacter = (char: string): string => {
  const codePoint = Option.getOrElse(String.codePointAt(char, 0), () => 0)
  return Option.getOrElse(Record.get(jsonEscapes, char), () =>
    codePoint >= 0x20 && codePoint <= 0x7e
      ? char
      : codePoint > 0xffff
        ? `\\u${hex(0xd800 + Math.floor((codePoint - 0x10000) / 0x400), 4)}\\u${hex(0xdc00 + ((codePoint - 0x10000) % 0x400), 4)}`
        : `\\u${hex(codePoint, 4)}`
  )
}

/**
 * `json.dumps(value)` of a value decoded from JSON, with its defaults: `", "`
 * and `": "` between items, every character outside printable ASCII escaped,
 * and a number as `repr` writes it. JSON's text is gone by then, and with it
 * what Python reads in some numbers: a float written without a fraction
 * (`1.0`) is written as an int (`1`); the int `-0`, which Python writes `0`,
 * as the float `-0.0`; and an int past 2^53, whose digits Python keeps, as
 * a float (`1e+16` for `10000000000000000`).
 */
export const jsonDumps = (value: unknown): string => {
  if (Predicate.isNumber(value) && !Number.isFinite(value)) {
    return Number.isNaN(value) ? "NaN" : value > 0 ? "Infinity" : "-Infinity"
  }
  if (Predicate.isString(value)) {
    return `"${Array.join(
      Array.map(Array.fromIterable(value), (char) => jsonCharacter(char)),
      ""
    )}"`
  }
  if (Array.isArray(value)) {
    return `[${Array.join(
      Array.map(value, (item) => jsonDumps(item)),
      ", "
    )}]`
  }
  if (Predicate.isObject(value)) {
    return `{${Array.join(
      Array.map(Record.toEntries(value), ([key, item]) => `${jsonDumps(key)}: ${jsonDumps(item)}`),
      ", "
    )}}`
  }
  return value === null || value === undefined ? "null" : Predicate.isBoolean(value) ? `${value}` : repr(value)
}

// `urllib.parse.unquote` decodes each run of ASCII on its own: its escapes as
// UTF-8 bytes (split on them, an escape is every other piece), a bad sequence
// as U+FFFD, as `errors="replace"` does, and a byte order mark kept.
const unquoteAscii = (run: string): string =>
  new TextDecoder("utf-8", { ignoreBOM: true }).decode(
    new Uint8Array(
      Array.flatMap(String.split(run, /(%[0-9A-Fa-f]{2})/u), (piece, i) =>
        i % 2 === 1
          ? [Number.parseInt(String.slice(piece, 1), 16)]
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

/** `urllib.parse.quote(text, safe="")`: every byte of its UTF-8 escaped but letters, digits and `_.-~`. */
export const quote = (text: string): string =>
  Array.join(
    Array.map(Array.fromIterable(new TextEncoder().encode(text)), (byte) => {
      const char = globalThis.String.fromCodePoint(byte)
      return /[\w.~-]/.test(char) ? char : `%${String.toUpperCase(String.padStart(byte.toString(16), 2, "0"))}`
    }),
    ""
  )

/**
 * The parts of `os.path.abspath(os.path.join(base, path))`, for a `base` given
 * by its parts: a `path` that starts with `/` starts from the root instead, `.`
 * and empty parts go, and `..` drops the part before it, or nothing at the
 * root.
 */
export const resolve = (base: ReadonlyArray<string>, path: string): ReadonlyArray<string> =>
  Array.reduce(String.split(path, "/"), String.startsWith(path, "/") ? [] : base, (parts, part) =>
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

/** `os.path.basename(path)`. */
export const basename = (path: string): string => Option.getOrElse(Array.last(String.split(path, "/")), () => path)

/**
 * Python's `os.path.splitext` of a file name: the part before its last `.`,
 * and the rest, but no extension when only dots come before that `.`.
 */
export const splitext = (name: string): readonly [root: string, extension: string] =>
  Option.match(
    Option.filter(
      String.lastIndexOf(name, "."),
      (dot) => !String.includes(String.slice(name, dot), "/") && !/^\.*$/u.test(basename(String.slice(name, 0, dot)))
    ),
    {
      onNone: () => [name, ""] as const,
      onSome: (dot) => [String.slice(name, 0, dot), String.slice(name, dot)] as const
    }
  )

const hexDigits = (count: number) =>
  Effect.map(
    Effect.forEach(Array.range(1, count), () => Random.nextIntBetween(0, 15)),
    (random) =>
      Array.join(
        Array.map(random, (digit) => digit.toString(16)),
        ""
      )
  )

/**
 * `uuid.uuid4()`, which makes the ids ComfyUI gives an asset, and a prompt or
 * a socket sent without one: random hex digits, but for the
 * version (4) and the variant (8 to b).
 */
export const uuid4 = Effect.map(
  Effect.all([hexDigits(8), hexDigits(4), hexDigits(3), Random.nextIntBetween(8, 11), hexDigits(3), hexDigits(12)]),
  ([a, b, c, variant, d, e]) => `${a}-${b}-4${c}-${variant.toString(16)}${d}-${e}`
)

/**
 * A time, in microseconds since 1970, as Python's `datetime.isoformat()`
 * writes it: with no zone (the fake's is UTC), and with microseconds unless
 * they are 0.
 */
export const isoformat = (micros: number): string => {
  const seconds = String.slice(DateTime.formatIso(DateTime.makeUnsafe(Math.floor(micros / 1000))), 0, 19)
  const fraction = micros % 1_000_000
  return fraction === 0 ? seconds : `${seconds}.${String.padStart(`${fraction}`, 6, "0")}`
}
