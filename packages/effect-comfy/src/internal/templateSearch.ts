/**
 * Which workflows of the template gallery fit a few words best, for
 * `SearchTemplates`.
 *
 * The ranking is BM25 with its usual parameters, over one text per workflow: a
 * word of the query counts for more the fewer workflows have it, the more often
 * this one has it, and the shorter this one's text is. What the gallery needed
 * besides (`docs/workflows.md`, "Searching the gallery", says how it was
 * tried):
 *
 * - A title counts twice.
 * - Words that differ only in their endings are one word.
 * - Short forms are spelled out: `t2v` and `txt2vid` are "text to video".
 * - "text to speech" also counts as a whole, which "speech to text" does not
 *   have, though it has the same words.
 * - A template that is used more goes first among those that fit about as
 *   well: a hundred of ComfyUI's are for "text to image".
 */
import { Array, Number, Option, Order, Record, Result, String } from "effect"
import { GalleryEntry } from "../ComfySchema.ts"

const defaultLimit = 10

// BM25's own: how soon more of the same word stops to count, and how much a
// long text is held against a workflow.
const K1 = 1.2
const B = 0.75

// How much of its score the most used template gains over one nobody used.
const POPULARITY = 0.5

// What people write short, in the words of ComfyUI's titles and tags.
const spelledOut: Readonly<Record<string, string>> = {
  lipsync: "lip sync",
  tts: "text to speech"
}

// The sides of `t2v`, `img2img` and `text2speech`. By itself, `i` or `a` is a word.
const sides: Readonly<Record<string, string>> = {
  "3d": "3d",
  a: "audio",
  audio: "audio",
  flf: "first last frame",
  i: "image",
  ia: "image audio",
  image: "image",
  img: "image",
  r: "reference",
  ref: "reference",
  s: "speech",
  speech: "speech",
  t: "text",
  text: "text",
  ti: "text image",
  txt: "text",
  v: "video",
  vid: "video",
  video: "video"
}

// Words that say nothing about a workflow. A title or description has few of
// them, so by their number alone "want" or "make" would count for much.
const ignored: ReadonlySet<string> = new Set(
  String.split(
    "a about again all also am an and any anything are as at be been being both but by can could did do does doing down each every few for from gave get give had has have here how i if in into is it its just let like made make makes making many may me might more most much must my need needs new no not now of off on one only or other our out over own please really same shall should so some something such take than that the their them then there these they thing this those to too under up us use using very want wants was way we were what when where which who will with without would you your",
    " "
  )
)

// "Wan2.2" is `Wan` and `2.2`, but `flf2v`, `3D` and `H3` are one word each.
const wordPattern = /\p{L}{2,}(?=\d+(?:\.\d+)*(?![\p{L}\d]))|\d+(?:\.\d+)+|[\p{L}\p{N}]+/gu

// The end of "dog's", "you'll" and "can't", which is no word.
const shortened = /(?<=[\p{L}\p{N}])['\u{2019}]\p{L}{1,2}(?!\p{L})/gu

// "WanVideoWrapper" is itself and `Wan`, `Video` and `Wrapper`: the examples
// of custom nodes have no text but such names.
const withParts = (word: string): ReadonlyArray<string> => {
  const parts = String.split(word, /(?<=\p{Ll})(?=\p{Lu})/u)
  return parts.length === 1 ? parts : [word, ...parts]
}

const longForm = (word: string): string =>
  Option.getOrElse(Record.get(spelledOut, word), () => {
    const [, from = "", into = ""] = /^(3d|\p{L}+)2(3d|\p{L}+)$/u.exec(word) ?? []
    const side = (name: string) => Option.getOrElse(Record.get(sides, name), () => name)
    return Record.has(sides, from) || Record.has(sides, into) ? `${side(from)} to ${side(into)}` : word
  })

const wordsOf = (text: string): ReadonlyArray<string> =>
  Array.flatMap(Array.fromIterable(String.matchAll(String.replace(text, shortened, ""), wordPattern)), ([found]) =>
    Array.flatMap(withParts(found), (part) => String.split(longForm(String.toLowerCase(part)), " "))
  )

// What a word loses, and what takes its place. Each says what must be left for
// it to be an ending: "string" and "feed" stay as they are.
const endings: ReadonlyArray<readonly [ending: RegExp, instead: string]> = [
  // movies, movie, story
  [/(?<=..)ies?$|(?<=.[^aeiou])y$/, "i"],
  // boxes, images, but not glass, focus or tennis
  [/(?<=ss|sh|ch|x)es$|(?<=.[^sui])s$/, ""],
  // segmentation, visualization
  [/(?<=iz|is|ent|orm|stor)ation$/, ""],
  // generation, generator, generate: with its `at`, or "animated" would be "anime"
  [/(?<=at)(?:ion|or|ing|ed|e)$/, ""],
  // upscaling, upscaled, upscaler, extraction, replacement, removal
  [/(?<=[aeiouy].*)(?<=...)(?:ing|ed|er|ion|ement|(?<=v)al)$/, ""],
  // cutting, without its "ing"
  [/(?<=..)([bdfgmnprt])\1$/, "$1"],
  // upscale
  [/(?<=...)e$/, ""]
]

// These only look as if they had one: a "flower" is no "flow", nor a "poster" a "post".
const whole: ReadonlySet<string> = new Set(["flower", "poster"])

// No real word is longer, and one that is, such as a long run of letters, would
// take long to cut, one ending after another.
const longestWord = 40

// A word without its endings, for comparing only: "captionings", "captioned" and
// "captions" are all `capt`.
const stem = (word: string): string =>
  whole.has(word) || word.length > longestWord || /\d/.test(word)
    ? word
    : Option.match(
        Array.findFirst(endings, ([ending]) => ending.test(word)),
        {
          onNone: () => word,
          onSome: ([ending, instead]) => stem(String.replace(word, ending, instead))
        }
      )

// What a text is found by.
const termsOf = (text: string): ReadonlyArray<string> => {
  const words = wordsOf(text)
  return [
    ...Array.filterMap(words, (word) => (ignored.has(word) ? Result.failVoid : Result.succeed(stem(word)))),
    ...Array.filterMap(Array.window(words, 3), ([from, to, into]) =>
      to === "to" && !ignored.has(from) && !ignored.has(into)
        ? Result.succeed(`${stem(from)} to ${stem(into)}`)
        : Result.failVoid
    )
  ]
}

const textsOf = (entry: GalleryEntry): ReadonlyArray<string> =>
  GalleryEntry.match(entry, {
    Builtin: ({ description = "", models = [], name, tags = [], title = "" }) => [
      title,
      title,
      description,
      name,
      ...tags,
      ...models
    ],
    Custom: ({ module, name }) => [name, module]
  })

const usesApiNodes = (entry: GalleryEntry): boolean => GalleryEntry.guards.Builtin(entry) && entry.apiNodes === true

// Grows slower than the count, so that the few most used do not outdo the rest.
const popularityOf = (entry: GalleryEntry): number =>
  GalleryEntry.guards.Builtin(entry) ? Math.log1p(Math.max(0, entry.usage ?? 0)) : 0

const byScore: Order.Order<{ readonly score: number }> = Order.flip(
  Order.mapInput(Order.Number, ({ score }: { readonly score: number }) => score)
)

/** The workflows of the gallery that have a word of `query`, the best fit first. */
export const searchTemplates = (
  gallery: ReadonlyArray<GalleryEntry>,
  options: {
    readonly query: string
    readonly localOnly?: boolean | undefined
    readonly limit?: number | undefined
  }
): ReadonlyArray<GalleryEntry> => {
  const entries = options.localOnly === true ? Array.filter(gallery, (entry) => !usesApiNodes(entry)) : gallery
  const texts = Array.map(entries, (entry) => Array.flatMap(textsOf(entry), (text) => termsOf(text)))
  const meanLength = Number.sumAll(Array.map(texts, (terms) => terms.length)) / texts.length

  // Each entry's terms that the query has, with every place it has them.
  const wanted = new Set(termsOf(options.query))
  const matches = Array.map(texts, (terms) =>
    Array.groupBy(
      Array.filter(terms, (term) => wanted.has(term)),
      (term) => term
    )
  )
  const rarities = Record.map(
    Array.groupBy(
      Array.flatMap(matches, (found) => Record.keys(found)),
      (term) => term
    ),
    ({ length: having }) => Math.log1p((entries.length - having + 0.5) / (having + 0.5))
  )
  const fits = Array.zipWith(matches, texts, (found, { length }) =>
    Number.sumAll(
      Array.map(Record.toEntries(found), ([term, { length: count }]) => {
        const rarity = Option.getOrElse(Record.get(rarities, term), () => 0)
        return (rarity * count) / (count + K1 * (1 - B + (B * length) / meanLength))
      })
    )
  )

  const mostUsed = Array.reduce(entries, 0, (most, entry) => Math.max(most, popularityOf(entry)))
  const found = Array.filterMap(Array.zip(entries, fits), ([entry, fit]) => {
    const popularity = popularityOf(entry)
    const score = popularity === 0 ? fit : fit * (1 + (POPULARITY * popularity) / mostUsed)
    return fit > 0 ? Result.succeed({ entry, score }) : Result.failVoid
  })
  return Array.map(Array.take(Array.sort(found, byScore), options.limit ?? defaultLimit), ({ entry }) => entry)
}
