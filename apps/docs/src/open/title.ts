/**
 * What to call a workflow that someone opens: the name of its file, or, when
 * that says nothing, what it is told to make, or the node that says most.
 */
import { Array, Option, String } from "effect"
import { nameOf } from "./files.ts"

// What ComfyUI, a browser or a camera calls a file on its own.
const sayingNothing =
  /^(?:comfyui|temp|tmp|workflow|unsaved workflow|untitled|default|api|prompt|image|picture|img|download|pasted|screenshot|test|new|copy|final|v)?[\s\d.()-]*(?:api|copy|final|temp|v)?[\s\d.()-]*$/i

// What people put in front of a prompt whatever it is about.
const praise =
  /^(?:\(*)(?:masterpiece|(?:best|high|highest|good|amazing|very aesthetic|absurdres|ultra|top)[\s-]*(?:quality|res|resolution|detailed)?|\d+k(?: \w+)?|hdr|highres|highly detailed|ultra[\s-]?detailed|detailed|intricate|newest|recent|safe|general|sensitive|rating[:_]?\s*\w+|score[_ ]\d.*|source[_ ]\w+|raw photo|photorealistic|realistic)[\s:.\d()]*$/i

const longest = 46

/** The first words of a prompt that say what is in the picture. */
const subjectIn = (prompt: string): Option.Option<string> => {
  const phrases = Array.filter(
    Array.map(String.split(String.replaceAll(prompt, /[()[\]{}<>]|:\d+(?:\.\d+)?/g, ""), /[,.;\n]+/), (each) =>
      String.trim(each)
    ),
    (each) => each !== "" && !praise.test(each)
  )
  const [first = "", second = ""] = phrases
  const text = first.length < 14 && second !== "" ? `${first}, ${second}` : first
  if (text === "") {
    return Option.none()
  }
  const cut = text.length <= longest ? text : String.replace(String.slice(text, 0, longest), /\s+\S*$/, "\u{2026}")
  return Option.some(`\u{201c}${cut}\u{201d}`)
}

export const titleFor = (
  file: string,
  about: {
    readonly prompt: Option.Option<string>
    /** The title of a node. */
    readonly telling: Option.Option<string>
  }
): string => {
  const name = String.trim(String.replaceAll(String.replaceAll(nameOf(file), /_/g, " "), /\s+/g, " "))
  return sayingNothing.test(name)
    ? Option.getOrElse(
        Option.orElse(
          Option.flatMap(about.prompt, (text) => subjectIn(text)),
          () => about.telling
        ),
        () => (name === "" ? "A workflow" : name)
      )
    : String.capitalize(name)
}
