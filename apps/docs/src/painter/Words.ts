/** What a prompt asks for: the words in it that can be painted, and in which colors. */
import { Array, Match, Option, Record, String } from "effect"
import { hash } from "./Dice.ts"
import type { Color } from "./Inks.ts"

/** Every word, with the phrases that mean it. The first of them is the one to suggest. */
const vocabulary = {
  subjects: {
    lighthouse: ["lighthouse", "light house", "beacon"],
    bottle: ["glass bottle", "bottle", "flask", "jar", "vial", "potion", "terrarium"],
    sailboat: ["sailboat", "sail boat", "sailing boat", "sailing ship", "sail", "boat", "ship", "yacht", "schooner"],
    cabin: ["cabin", "log cabin", "hut", "cottage", "chalet", "lodge", "farmhouse", "house"],
    balloon: ["hot air balloon", "balloon"],
    mountains: ["mountains", "mountain", "mountainous", "peak", "summit", "alps", "alpine", "cliff", "volcano"],
    moon: ["moon", "full moon", "moonlit", "moonlight"],
    crescent: ["crescent moon", "crescent", "half moon", "new moon"],
    planet: ["planet", "saturn", "jupiter", "ringed planet", "gas giant"],
    sun: ["sun"],
    palms: ["palm trees", "palm tree", "palm", "coconut tree", "tropical"],
    cactus: ["cactus", "cacti", "saguaro"],
    flowers: ["flowers", "flower", "wildflower", "poppy", "tulip", "daisy", "sunflower"],
    blossom: ["cherry blossom", "blossom", "cherry tree", "sakura"],
    birds: ["birds", "bird", "seagull", "gull", "geese", "swallow"]
  },
  places: {
    sea: ["sea", "ocean", "wave", "harbor", "harbour", "bay"],
    beach: ["beach", "seashore", "seaside", "coast"],
    island: ["island", "isle", "atoll"],
    lake: ["lake", "pond", "lagoon", "reflection"],
    river: ["river", "stream", "creek", "brook"],
    desert: ["desert", "dune", "sahara", "mesa"],
    snow: ["snow", "snowy", "winter", "wintry", "frozen", "frosty", "icy", "arctic"],
    meadow: ["meadow", "field", "prairie", "pasture", "grassland", "hill"],
    forest: ["forest", "woods", "woodland", "tree", "pine", "fir", "spruce"],
    autumn: ["autumn", "autumnal", "fall foliage", "fall colors"]
  },
  skies: {
    dawn: ["dawn", "sunrise", "daybreak", "morning"],
    day: ["day", "daytime", "daylight", "sunny", "noon", "midday", "afternoon", "summer", "blue sky", "clear sky"],
    sunset: ["sunset", "sundown", "golden hour"],
    dusk: ["dusk", "twilight", "nightfall", "blue hour", "evening"],
    night: ["night", "nighttime", "nocturnal", "midnight"],
    storm: ["storm", "stormy", "tempest", "hurricane", "gale"],
    lightning: ["lightning", "thunder", "thunderstorm", "thunderbolt"],
    rain: ["rain", "rainy", "raining", "drizzle", "downpour"],
    snowfall: ["snowfall", "snowing", "falling snow", "snowflake", "blizzard"],
    fog: ["fog", "foggy", "mist", "misty", "haze", "hazy"],
    clouds: ["clouds", "cloud", "cloudy", "overcast"],
    rainbow: ["rainbow"],
    stars: ["stars", "star", "starry", "starlit", "constellation"],
    galaxy: ["galaxy", "milky way", "nebula", "cosmos", "cosmic", "universe", "outer space"],
    aurora: ["aurora", "aurora borealis", "northern lights", "polar lights"]
  }
} as const

const colorNames: Record.ReadonlyRecord<Color, Array.NonEmptyReadonlyArray<string>> = {
  red: ["red", "crimson", "scarlet", "ruby"],
  orange: ["orange", "tangerine", "amber"],
  gold: ["gold", "golden", "yellow", "yellowish"],
  green: ["green", "emerald", "lime", "olive"],
  teal: ["teal", "turquoise", "cyan", "aqua"],
  blue: ["blue", "azure", "navy", "indigo", "cobalt"],
  purple: ["purple", "violet", "lilac", "lavender", "mauve"],
  pink: ["pink", "magenta", "fuchsia", "rose"],
  brown: ["brown", "sepia", "bronze", "copper"],
  white: ["white", "ivory", "cream"],
  gray: ["gray", "grey", "silver", "monochrome", "grayscale"],
  black: ["black", "ebony"]
}

type Vocabulary = typeof vocabulary

/** A thing, a place or a sky that can be painted. */
export type Word = { readonly [Group in keyof Vocabulary]: keyof Vocabulary[Group] }[keyof Vocabulary]

export interface Said {
  readonly word: Word
  /** The color it is to have, where it can have one of its own. */
  readonly color?: Color | undefined
  /** Whether the prompt asks for more than one. */
  readonly many?: boolean | undefined
  /** Whether the prompt puts it in the bottle. */
  readonly within?: boolean | undefined
}

/** What to paint. */
export interface Scene {
  /** In the prompt's order, each once. */
  readonly words: ReadonlyArray<Said>
  /** What the prompt says to leave out. */
  readonly without: ReadonlyArray<Word>
  /** The colors of the whole picture. */
  readonly colors: ReadonlyArray<Color>
  /** A number for the prompt's exact text, so that every edit of it changes something. */
  readonly text: number
}

/** The words to suggest to someone who writes a prompt. */
export const known = {
  subjects: Array.map(Record.values(vocabulary.subjects), ([first]) => first),
  places: Array.map(Record.values(vocabulary.places), ([first]) => first),
  skies: Array.map(Record.values(vocabulary.skies), ([first]) => first),
  colors: Array.map(Record.values(colorNames), ([first]) => first)
}

type Term =
  | { readonly is: "word"; readonly word: Word; readonly many: boolean }
  | { readonly is: "color"; readonly color: Color }
  /** "No" and "without", which keep the next thing out. */
  | { readonly is: "no" }
  | { readonly is: "or" }
  | { readonly is: "and" }
  /** "In", which may lead to a bottle, or follow what is in it. */
  | { readonly is: "in" }
  /** "With" and "of", after which a bottle's contents may come. */
  | { readonly is: "with" }
  | { readonly is: "article" }
  /** What parts a color from what comes after it: "a red sky over a cabin". */
  | { readonly is: "stop" }
  | { readonly is: "other" }

const entries = <Name extends string>(
  names: Record.ReadonlyRecord<Name, ReadonlyArray<string>>,
  term: (name: Name) => Term
) =>
  Array.flatMap(Record.toEntries(names), ([name, phrases]) =>
    Array.map(phrases, (phrase): readonly [phrase: string, term: Term] => [phrase, term(name)])
  )
const all = (phrases: ReadonlyArray<string>, term: Term) =>
  Array.map(phrases, (phrase): readonly [phrase: string, term: Term] => [phrase, term])
const one = (word: Word): Term => ({ is: "word", word, many: false })

const terms: Record.ReadonlyRecord<string, Term> = Record.fromEntries([
  ...entries(vocabulary.subjects, (word) => one(word)),
  ...entries(vocabulary.places, (word) => one(word)),
  ...entries(vocabulary.skies, (word) => one(word)),
  ...entries(colorNames, (color) => ({ is: "color", color })),
  ...all(["no", "without", "not", "minus"], { is: "no" }),
  ...all(["or", "nor"], { is: "or" }),
  ...all(["and"], { is: "and" }),
  ...all(["in", "inside", "inside of", "within", "into"], { is: "in" }),
  ...all(["with", "of", "containing", "holding", "full", "filled"], { is: "with" }),
  ...all(["a", "an", "the"], { is: "article" }),
  ...all(["on", "at", "by", "beside", "over", "under", "above", "below", "behind", "near", "sky"], { is: "stop" }),
  // Mountains have snow on them as it is, and the land around them has none.
  ...all(["snow capped", "snowcapped", "snow covered peak"], { is: "other" })
])

/** The singular forms that a word could be the plural of. */
const singulars = (token: string): ReadonlyArray<string> => [
  ...(String.endsWith(token, "ies") ? [`${String.slice(token, 0, -3)}y`] : []),
  ...(String.endsWith(token, "es") ? [String.slice(token, 0, -2)] : []),
  ...(String.endsWith(token, "s") ? [String.slice(token, 0, -1)] : [])
]

const lookUp = (phrase: string): Option.Option<Term> =>
  Option.orElse(Record.get(terms, phrase), () =>
    Option.map(
      Array.findFirst(singulars(phrase), (single) => Record.get(terms, single)),
      (term): Term => (term.is === "word" ? { ...term, many: true } : term)
    )
  )

const longest = 3

/** The longest phrase that starts at a token, and how many tokens it has. */
const termAt = (tokens: ReadonlyArray<string>, start: number): readonly [term: Term, length: number] =>
  Option.getOrElse(
    Array.findFirst(Array.range(0, longest - 1), (shorter) => {
      const length = longest - shorter
      const phrase = Array.take(Array.drop(tokens, start), length)
      return phrase.length < length
        ? Option.none()
        : Option.map(lookUp(Array.join(phrase, " ")), (term): readonly [term: Term, length: number] => [term, length])
    }),
    (): readonly [term: Term, length: number] => [{ is: "other" }, 1]
  )

/** What can have a color of its own. Said of anything else, a color is the whole picture's. */
const paintable: ReadonlyArray<Word> = [
  "lighthouse",
  "bottle",
  "sailboat",
  "cabin",
  "balloon",
  "moon",
  "crescent",
  "planet",
  "sun",
  "flowers",
  "blossom",
  "galaxy",
  "aurora"
]

interface Reading extends Omit<Scene, "text"> {
  /** The color that was just said, and waits for what has it. */
  readonly color: Color | undefined
  /** Whether what comes next is to be left out, or was, or would be if "and" went on with it. */
  readonly out: "next" | "last" | "maybe" | undefined
  /** The words of this clause, and those of them that a bottle right after them would have in it. */
  readonly clause: ReadonlyArray<Word>
  readonly close: ReadonlyArray<Word>
  /** Whether "in" was just said. */
  readonly into: boolean
  /** Whether the bottle was just said, or what comes next is in it. */
  readonly bottle: "said" | "open" | undefined
}

const addTo = <A>(list: ReadonlyArray<A>, item: A | undefined): ReadonlyArray<A> =>
  item === undefined || Array.contains(list, item) ? list : Array.append(list, item)

const say = (words: ReadonlyArray<Said>, said: Said): ReadonlyArray<Said> =>
  Array.some(words, (each) => each.word === said.word)
    ? Array.map(words, (each) =>
        each.word === said.word
          ? {
              ...each,
              color: each.color ?? said.color,
              many: each.many === true || said.many === true,
              within: each.within === true || said.within === true
            }
          : each
      )
    : Array.append(words, said)

const putIn = (words: ReadonlyArray<Said>, some: ReadonlyArray<Word>): ReadonlyArray<Said> =>
  Array.map(words, (said) =>
    said.word !== "bottle" && Array.contains(some, said.word) ? { ...said, within: true } : said
  )

/** Ends a part of a clause: a color in it that nothing took is the whole picture's, and "with a cabin inside" is over. */
const part = (reading: Reading): Reading => {
  const over = reading.into && Array.contains(reading.clause, "bottle")
  return {
    ...reading,
    words: over ? putIn(reading.words, reading.close) : reading.words,
    colors: reading.out ? reading.colors : addTo(reading.colors, reading.color),
    color: undefined,
    out: reading.out === "next" ? reading.out : undefined,
    close: [],
    into: false,
    bottle: over || reading.bottle === "said" ? undefined : reading.bottle
  }
}

const readWord = (reading: Reading, { many, word }: Extract<Term, { readonly is: "word" }>): Reading => {
  const { bottle, clause, close, color, colors, into, out, without, words } = reading
  if (out === "next" || out === "maybe") {
    return { ...reading, without: addTo(without, word), color: undefined, out: "last" }
  }
  const own = Array.contains(paintable, word)
  const said = say(words, { word, color: own ? color : undefined, many, within: bottle === "open" })
  // "A cabin by a lake in a bottle" has both in it, and "a forest bottle" the forest.
  const inside = into && Array.isReadonlyArrayEmpty(clause) ? Array.map(words, (each) => each.word) : clause
  return {
    ...reading,
    words: word === "bottle" ? putIn(said, into ? inside : close) : said,
    colors: own ? colors : addTo(colors, color),
    color: undefined,
    out: undefined,
    clause: Array.append(clause, word),
    close: into ? [word] : Array.append(close, word),
    into: false,
    bottle: word === "bottle" ? "said" : bottle === "said" ? undefined : bottle
  }
}

const read = (reading: Reading, term: Term): Reading =>
  Match.value(term).pipe(
    Match.discriminatorsExhaustive("is")({
      no: () => ({ ...part(reading), out: "next" as const }),
      // Of two colors for one thing, "red and white", the first is its paint.
      color: ({ color }) => ({ ...reading, color: reading.color ?? color }),
      or: () => ({ ...reading, out: reading.out === "last" ? ("next" as const) : reading.out }),
      and: () => ({ ...reading, out: reading.out === "last" ? ("maybe" as const) : reading.out }),
      in: () => ({ ...part(reading), close: reading.close, bottle: reading.bottle, into: true }),
      with: () => ({ ...part(reading), bottle: reading.bottle && ("open" as const) }),
      article: () => (reading.into ? reading : part(reading)),
      stop: () => part(reading),
      word: (said) => readWord(reading, said),
      other: () => ({
        ...reading,
        out: reading.out === "next" ? reading.out : undefined,
        bottle: reading.bottle === "said" ? undefined : reading.bottle
      })
    })
  )

const readClause = (start: Reading, clause: string): Reading => {
  const tokens = Array.filter(String.split(clause, /\s+/), (token) => String.isNonEmpty(token))
  let reading = start
  let at = 0
  while (at < tokens.length) {
    const [term, length] = termAt(tokens, at)
    reading = read(reading, term)
    at += length
  }
  return { ...part(reading), out: undefined, clause: [], bottle: undefined }
}

/** Reads what a prompt asks for. Words it doesn't know are ignored, and what is both asked for and left out is left out. */
export const understand = (prompt: string): Scene => {
  const clauses = String.split(String.replaceAll(String.toLowerCase(prompt), /[-_']/g, " "), /[^\p{L}\s]+/u)
  const start: Reading = {
    words: [],
    without: [],
    colors: [],
    color: undefined,
    out: undefined,
    clause: [],
    close: [],
    into: false,
    bottle: undefined
  }
  const { colors, without, words } = Array.reduce(clauses, start, (reading, clause) => readClause(reading, clause))
  return {
    words: Array.filter(words, (said) => !Array.contains(without, said.word)),
    without,
    colors,
    text: hash(prompt)
  }
}
