/** Pictures that the site's own painter made, for a fake ComfyUI to answer with. */
import { Array, Order, String } from "effect"

const pictures = [
  ["storm", "a lighthouse on a cliff in a storm, lightning, night"],
  ["sail", "a red sailboat on the sea at sunset"],
  ["cabin", "a log cabin in the snow under the northern lights"],
  ["balloons", "hot air balloons over a meadow at dawn"],
  ["desert", "a cactus in the desert under a crescent moon, dusk"],
  ["blossom", "a pink cherry blossom by a lake in the morning mist"],
  ["planet", "a ringed planet over the mountains, starry night"],
  ["palms", "palm trees on an island at dusk, full moon"],
  ["bottle", "a galaxy in a glass bottle on the beach, night"],
  ["autumn", "an autumn forest by a river, fog"],
  ["flowers", "a field of red flowers on a sunny day, clouds"],
  ["rainbow", "a rainbow over the mountains, rain"]
] as const

export interface Picture {
  readonly name: string
  readonly prompt: string
  /** Where the site has it. */
  readonly href: string
  /** What a sampler shows of it as it goes on, small and clearer from one to the next. */
  readonly previews: ReadonlyArray<string>
}
const make = (name: string, prompt: string): Picture => ({
  name,
  prompt,
  href: `/pictures/${name}.webp`,
  previews: Array.map([1, 2, 3, 4, 5], (step) => `/pictures/previews/${name}-${step}.jpg`)
})
export const all: ReadonlyArray<Picture> = Array.map(pictures, ([name, prompt]) => make(name, prompt))

/** The words of a text that say something, each once. */
export const wordsOf = (text: string): ReadonlyArray<string> =>
  Array.dedupe(Array.filter(String.split(String.toLowerCase(text), /[^a-z]+/), (word) => word.length > 2))

/** The one whose prompt has the most words of a text. */
export const pictureOf = (text: string): Picture => {
  const wanted = wordsOf(text)
  const shared = ({ prompt }: Picture) => Array.intersection(wordsOf(prompt), wanted).length
  const [first] = Array.sort(all, Order.flip(Order.mapInput(Order.Number, (each: Picture) => shared(each))))
  return first ?? make("bottle", "")
}
