/**
 * What a person's words ask for: the thing in another colour, another thing, or
 * another place for it.
 *
 * @since 0.0.0
 */
import { Array, Option, Record, Schema, String } from "effect"

/**
 * What is to change.
 *
 * - `color`: the part keeps its own surface, and only its colour changes.
 * - `new`: the part becomes something else.
 * - `around`: the part stays as it is, and everything around it changes.
 *
 * @since 0.0.0
 * @category models
 */
export const Way = Schema.Literals(["color", "new", "around"])

/**
 * @since 0.0.0
 * @category models
 */
export type Way = typeof Way.Type

const COLORS = new Set(
  String.split(
    "amber apricot aqua azure beige black blonde blue brass bronze brown burgundy camel caramel charcoal chocolate cobalt " +
      "copper coral cream crimson cyan emerald fuchsia gold golden gray green grey indigo ivory jade khaki lavender lemon " +
      "lilac lime magenta mahogany maroon mauve mint mustard navy ochre olive orange peach petrol pink plum purple red " +
      "rose ruby rust sage salmon sand scarlet silver sky slate tan taupe teal terracotta tomato turquoise violet white " +
      "wine yellow",
    " "
  )
)

// Words that say which kind of a colour is meant.
const SHADES = new Set(
  String.split(
    "bright brighter burnt cool cooler dark darker deep deeper dusty faded hot light lighter muted neon off pale paler " +
      "pastel rich royal slightly soft softer very warm warmer",
    " "
  )
)

// Things that do so too, each for colours of its own: bottle green, ice blue. A bottle red is a bottle.
const NAMESAKES: Record.ReadonlyRecord<string, RegExp> = {
  baby: /^(?:blue|pink)$/u,
  bottle: /^green$/u,
  forest: /^green$/u,
  ice: /^blue$/u,
  midnight: /^(?:black|blue)$/u,
  powder: /^(?:blue|pink)$/u,
  racing: /^(?:green|red)$/u,
  sea: /^(?:blue|green)$/u
}

// Words with the thing right behind them: "the bottle green" is a bottle.
const POINTERS = new Set(["the", "this", "that", "these", "those", "my", "our", "its", "their", "both", "all", "each"])

// Words that say that a colour is meant, or how much of one, and nothing else.
const FILLERS = new Set(
  String.split(
    "a an and at bit color colored colour coloured in it just less little make more much of only the to tone",
    " "
  )
)

// Words that ask for a change of the thing itself, and not for another one in its place.
const CHANGES = new Set(["change", "color", "colour", "dye", "make", "paint", "recolor", "recolour", "tint", "turn"])

const SHADE = /^(?:dark|light|bright|pal|deep|warm|cool|soft)er$/u

// "Put it on white marble", "Stand them in the snow", "a plain grey background".
const PLACES =
  /^\s*(?:put|place|set|stand|lay|show)\s+(?:it|them|this|these|the)\b|\b(?:background|backdrop|surroundings)\b/iu

const isColor = (word: string) =>
  COLORS.has(word) || COLORS.has(String.replace(word, /(?:ish|y)$/u, "")) || SHADE.test(word)

const isNamesake = (word: string, next: Option.Option<string>) =>
  Option.exists(Record.get(NAMESAKES, word), (colors) => Option.exists(next, (color) => colors.test(color)))

// Whether each of the words is a colour or tells how one is meant.
const shadesIn = (words: ReadonlyArray<string>) =>
  Array.map(words, (word, i) => isColor(word) || SHADES.has(word) || isNamesake(word, Array.get(words, i + 1)))

const wordsIn = (words: string) =>
  Array.filter(String.split(String.toLowerCase(words), /[^a-z]+/u), (word) => String.isNonEmpty(word))

/**
 * Whether the words ask for another colour and nothing else, so that the part
 * can keep its own surface: its grain, its seams and its shadows.
 *
 * @since 0.0.0
 * @category guards
 */
export const asksForColor = (words: string): boolean => {
  const said = wordsIn(words)
  const isOnlyColor =
    Array.some(said, (word) => isColor(word)) &&
    Array.every(Array.zip(said, shadesIn(said)), ([word, isShade]) => isShade || FILLERS.has(word))
  const isColoring =
    Option.exists(Array.head(said), (word) => CHANGES.has(word)) &&
    Option.exists(Array.last(said), (word) => isColor(word))
  return isOnlyColor || isColoring
}

/**
 * What the words ask to change, until the person says it with a button.
 *
 * @since 0.0.0
 * @category reading
 */
export const wayOf = (words: string): Way => (PLACES.test(words) ? "around" : asksForColor(words) ? "color" : "new")

/**
 * The start of the sentence. Models that follow orders want to be told what to
 * do with which thing, so it is begun for the person.
 *
 * @since 0.0.0
 * @category reading
 */
export const begun = (way: Way) => (way === "around" ? "Put it on " : "Make ")

/**
 * Whether there is nothing in the words yet but their start.
 *
 * @since 0.0.0
 * @category guards
 */
export const saysNothing = (words: string) => /^\s*(?:make|put(?:\s+it(?:\s+on)?)?)?\s*$/iu.test(words)

/**
 * The words for one picture, and what sets it apart from the others.
 *
 * @since 0.0.0
 * @category models
 */
export interface Wish {
  readonly words: string
  readonly label: string
}

// How many words at the end name a colour.
const colorAtEnd = (spoken: ReadonlyArray<string>): number => {
  const reversed = Array.reverse(spoken)
  const [last, ...before] = reversed
  if (last === undefined || !isColor(last)) {
    return 0
  }
  const count = Array.takeWhile(Array.reverse(shadesIn(spoken)), (isShade) => isShade).length
  const isThing = Option.exists(Array.get(reversed, count), (word) => POINTERS.has(word))
  return isThing ? 1 + Array.takeWhile(before, (word) => SHADES.has(word)).length : count
}

/**
 * One wish for each colour in a list, since a list asks for so many pictures and
 * not for one in all those colours. Other words are one wish.
 *
 * @since 0.0.0
 * @category reading
 */
export const wishesIn = (words: string): Array.NonEmptyReadonlyArray<Wish> => {
  const all = String.trim(words)
  const one: Wish = { words: all, label: "" }
  // "Black and white" is one look. With a comma it is a list.
  if (!String.includes(all, ",")) {
    return [one]
  }
  const [first, ...others] = Array.filter(
    Array.map(String.split(all, /\s*,\s*(?:and\s+|or\s+)?|\s+(?:and|or)\s+/iu), (piece) => String.trim(piece)),
    (piece) => String.isNonEmpty(piece)
  )
  const isListed = Array.every(others, (piece) => {
    const said = wordsIn(piece)
    return Array.some(said, (word) => isColor(word)) && Array.every(shadesIn(said), (isShade) => isShade)
  })
  if (first === undefined || others.length === 0 || !isListed) {
    return [one]
  }
  const spoken = String.split(first, /\s+/u)
  const count = colorAtEnd(Array.map(spoken, (word) => String.toLowerCase(word)))
  if (count === 0) {
    return [one]
  }
  const named = Array.takeRight(spoken, count)
  const start = Array.join(Array.dropRight(spoken, count), " ")
  const wish = (color: string): Wish => ({ words: String.trim(`${start} ${color}`), label: color })
  return [wish(Array.join(named, " ")), ...Array.map(others, (color) => wish(color))]
}
