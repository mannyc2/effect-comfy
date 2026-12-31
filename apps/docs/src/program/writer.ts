/**
 * What the fake ComfyUI answers for a language model. It has none: the prompts were written by hand, for the
 * sailboat of the guide `write-a-prompt`, and it chooses the model whose description has the most words of the request.
 */
import { Array, Formatter, Order, String } from "effect"
import { wordsOf } from "./pictures.ts"

const prose =
  "A small wooden sailboat with one red sail crosses a calm sea at sunset, seen from the side and a little above the water. The low sun stands to the right of the mast and draws a bright path over the ripples."
const words = "ink wash, small sailboat, one red sail, low sun, most of the paper empty"
const caption = {
  high_level_description: "A weathered wooden sign by the sea with the lettering SET SAIL.",
  compositional_deconstruction: {
    background: "a calm sea at sunset, with a bright path of light on the ripples",
    elements: [{ type: "text", text: "SET SAIL", desc: "large carved letters, painted white, across the sign" }]
  }
}

/** `- krea-2: Write a prompt for Krea 2, …`, as a question lists what there is to choose from. */
const choice = /^- (?<name>[\w-]+): (?<says>.+)$/gmu

const chosen = (question: string): string => {
  const wanted = wordsOf(Array.headNonEmpty(String.split(question, "\n")))
  const choices = Array.map(Array.fromIterable(String.matchAll(question, choice)), ({ groups = {} }) => ({
    name: groups["name"] ?? "",
    shared: Array.intersection(wordsOf(groups["says"] ?? ""), wanted).length
  }))
  const best = Array.sort(
    choices,
    Order.mapInput(Order.flip(Order.Number), (each: (typeof choices)[number]) => each.shared)
  )
  return Formatter.formatJson({ model: Array.map(best, ({ name }) => name)[0] })
}

/** What it writes for a prompt, in the form that it was told to write in. */
export const writes = (system: string, prompt: string): string =>
  String.includes(prompt, "Answer with one JSON object")
    ? chosen(prompt)
    : String.includes(system, "high_level_description")
      ? Formatter.formatJson(caption, { space: 2 })
      : String.includes(system, "commas between them")
        ? words
        : prose
