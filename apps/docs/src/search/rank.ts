/** How well a name goes with what someone typed. */
import { Array, Iterable, Option, Order, pipe, String } from "effect"

/** Something to be found: by its title first, then by the words that also belong to it, and last by what it is. */
export interface Findable {
  readonly title: string
  /** The name by which it is known inside what it is a part of: `run` for `comfy run`. */
  readonly own?: string | undefined
  /** What it is about. That is worth as much as its name. */
  readonly about?: string | undefined
  readonly words?: string | undefined
  readonly says?: string | undefined
  readonly text?: string | undefined
  /** What others are parts of comes before parts that match a little better. */
  readonly isWhole?: boolean | undefined
}

/** The words that someone typed. `get-queue` is two of them, as `get queue` is. */
export const wordsOf = (typed: string): ReadonlyArray<string> =>
  Array.filter(String.split(String.toLowerCase(typed), /[\s-]+/), (word) => word !== "")

const fillers = new Set(
  String.split(
    "a an and are as at be but by can do does for from how i if in into is it its my no not of on or so that the then there this to was what when where which who why will with you your",
    " "
  )
)

/** Whether a word says nothing of what someone looks for: `how`, `the`. */
export const isFiller = (word: string): boolean => fillers.has(word)

/** The words that have to be there. One that only fills is asked for in a name, such as `to-ts`, or when there is no other. */
const wantedOf = (typed: string): ReadonlyArray<string> => {
  const telling = Array.filter(String.split(typed, /\s+/), (word) => !isFiller(String.toLowerCase(word)))
  const wanted = wordsOf(Array.join(telling, " "))
  return Array.isReadonlyArrayEmpty(wanted) ? wordsOf(typed) : wanted
}

/** `streams` also means `stream`. */
const formsOf = (word: string): ReadonlyArray<string> =>
  word.length > 3 && /[^s]s$/.test(word) ? [word, String.slice(word, 0, -1)] : [word]

// Where a word starts inside a name: after a sign, and at a capital after a small letter.
const starts = (title: string): ReadonlyArray<number> =>
  Array.flatMap(Array.fromIterable(title), (_, at) =>
    at === 0 ||
    /[^\p{L}\p{N}]/u.test(title[at - 1] ?? "") ||
    /^[\p{Ll}\p{N}]\p{Lu}|^\p{Lu}\p{Lu}\p{Ll}/u.test(String.slice(title, at - 1, at + 2))
      ? [at]
      : []
  )

/** The word begins the text, but for two letters beside each other that are the wrong way around. */
const isSwapped = (text: string, word: string): boolean => {
  if (word.length > text.length) {
    return false
  }
  const at = Array.findFirstIndex(Array.fromIterable(word), (letter, index) => letter !== text[index])
  return Option.exists(
    at,
    (index) =>
      word[index] === text[index + 1] &&
      word[index + 1] === text[index] &&
      String.startsWith(text, String.slice(word, index + 2), index + 2)
  )
}

const isInOrder = (text: string, wanted: string): boolean => {
  let at = 0
  for (const letter of text) {
    if (letter === wanted[at]) {
      at += 1
    }
  }
  return at === wanted.length
}

/** Whether a word of the text begins so. What was typed can have signs in it, as `next.js` does. */
const hasStart = (text: string, word: string): boolean =>
  pipe(
    String.split(String.toLowerCase(text), word),
    Array.dropRight(1),
    // Each is what comes before the word, back to where it was last.
    Array.some((before, index) => !/[\p{L}\p{N}]$/u.test(index === 0 ? before : `${word}${before}`))
  )

/** What each way to match counts, the best first. Between them goes how much of the title is left. */
const ways = {
  same: 0,
  start: 1,
  about: 1,
  wordStart: 2,
  initials: 3,
  inside: 4,
  words: 5,
  says: 6,
  text: 7,
  swapped: 8,
  letters: 9
} as const

const wayOf = (
  word: string,
  { about = "", own, says = "", text = "", title, words = "" }: Findable
): Option.Option<number> => {
  const lower = String.toLowerCase(title)
  // `layer` is what `ComfyClient.layer` is called in its module.
  if (lower === word || own === word || String.endsWith(lower, `.${word}`)) {
    return Option.some(ways.same)
  }
  if (String.startsWith(lower, word)) {
    return Option.some(ways.start)
  }
  if (word.length > 2 && hasStart(about, word)) {
    return Option.some(ways.about)
  }
  const places = starts(title)
  if (Array.some(places, (at) => String.startsWith(lower, word, at))) {
    return Option.some(ways.wordStart)
  }
  const initials = Array.join(
    Array.map(places, (at) => String.slice(lower, at, at + 1)),
    ""
  )
  if (word.length > 1 && String.startsWith(initials, word)) {
    return Option.some(ways.initials)
  }
  if (String.includes(lower, word)) {
    return Option.some(ways.inside)
  }
  if (hasStart(words, word)) {
    return Option.some(ways.words)
  }
  if (word.length > 2 && hasStart(says, word)) {
    return Option.some(ways.says)
  }
  if (word.length > 2 && hasStart(text, word)) {
    return Option.some(ways.text)
  }
  if (word.length > 3 && Array.some(places, (at) => isSwapped(String.slice(lower, at), word))) {
    return Option.some(ways.swapped)
  }
  // Letters by themselves say something only when most of the name is there.
  return word.length > 3 && word.length * 3 > title.length && isInOrder(lower, word)
    ? Option.some(ways.letters)
    : Option.none()
}

const bestOf = (all: ReadonlyArray<Option.Option<number>>): Option.Option<number> => {
  const found = Array.getSomes(all)
  return Array.isReadonlyArrayEmpty(found) ? Option.none() : Option.some(Math.min(...found))
}

const joined = (name: string) => String.replaceAll(name, /[\s_-]/g, "")

/** Lower is better, and none is no match. Every word that tells something has to be there. */
export const rank = (typed: string): ((each: Findable) => Option.Option<number>) => {
  const words = wordsOf(typed)
  const wanted = wantedOf(typed)
  const together = Array.join(words, "")
  return (each) => {
    // `get queue` means `GetQueue` and `get-queue`.
    const whole =
      words.length > 1
        ? wayOf(together, {
            title: joined(each.title),
            own: Option.getOrUndefined(Option.map(Option.fromUndefinedOr(each.own), (own) => joined(own)))
          })
        : Option.none()
    const found = Option.all(
      // One at a time: at the first that isn't there, a text of many words is done.
      Iterable.map(wanted, (word) => bestOf(Array.map(formsOf(word), (form) => wayOf(form, each))))
    )
    const every = Option.map(
      // A sign alone, such as `-`, is no word.
      Option.filter(found, (all) => all.length > 0),
      (all) => Math.max(...all)
    )
    return Option.map(
      bestOf([whole, every]),
      (best) => best - (each.isWhole === true ? 1 : 0) + Math.min(each.title.length, 99) / 100
    )
  }
}

/** Whether the word itself is in what something is called, and not only in what is said of it. */
export const isCalled = (each: Findable, word: string): boolean =>
  Array.some(
    formsOf(String.toLowerCase(word)),
    (form) =>
      // Most don't even have its letters, and that is quick to see.
      Array.some([each.title, each.about ?? "", each.words ?? ""], (text) =>
        String.includes(String.toLowerCase(text), form)
      ) && Option.exists(wayOf(form, each), (way) => way <= ways.words)
  )

/** Those that match, the best first. Of two that match as well, the one that came first stays first. */
export const found = <A>(typed: string, all: ReadonlyArray<A>, of: (each: A) => Findable): ReadonlyArray<A> => {
  const score = rank(typed)
  return Array.map(
    Array.sortWith(
      Array.flatMap(all, (each) => Option.toArray(Option.map(score(of(each)), (value) => ({ each, value })))),
      ({ value }: { readonly value: number }) => value,
      Order.Number
    ),
    ({ each }) => each
  )
}
