/** The same picture from the command line: `comfy draw`, with what differs from what it does by itself. */
import { Array, Option, String } from "effect"
import { quoted } from "../../engine/shell.ts"
import { Part, type Settings } from "../../export/Settings.ts"
import { isOwn, isWindow, lacksResult, type Shot, stem } from "./shot.ts"

/** A value that starts with a dash is taken for an option, unless it belongs to one. */
const flag = (name: string, value: string): string =>
  `--${name}${String.startsWith(value, "-") ? "=" : " "}${quoted(value)}`

const when = (is: boolean, one: string): ReadonlyArray<string> => (is ? [one] : [])

/** How it is set, whichever workflow it is of. */
export const lookOf = (settings: Settings, hasPicture: boolean): ReadonlyArray<string> => {
  const { arrangement, colors, ground, look, notes, size } = settings
  return [
    ...when(size !== "fit", flag("size", size)),
    ...when(arrangement !== "tidy", flag("layout", arrangement)),
    // At a size that leaves the text small, the command would choose the overview by itself.
    ...when(look !== "nodes2" || size !== "fit", flag("look", look)),
    ...when(colors !== "dark", flag("theme", colors)),
    ...when(ground === "canvas", "--bare"),
    ...when(ground === "nothing", "--transparent"),
    // It takes the picture that a node shows, and a gradient without one.
    ...when(isWindow(settings) && ground !== (hasPicture ? "picture" : "gradient"), flag("backdrop", ground)),
    ...when(notes && arrangement !== "saved", "--notes")
  ]
}

/** What kind of a file it is. */
export const fileFlagsOf = ({ holdsWorkflow, scale }: Shot): ReadonlyArray<string> => [
  ...Array.map(Option.toArray(scale), (times) => flag("scale", `${times}`)),
  ...when(!holdsWorkflow, "--no-embed")
]

/** The options, each as it is written. */
export const flagsOf = (shot: Shot): ReadonlyArray<string> => {
  const { file, group, pictures, settings, title } = shot
  const { part } = settings
  const isInside = Part.guards.Inside(part)
  return [
    ...Array.map(Option.toArray(group), (each) => flag("only", each.title)),
    ...(isInside ? [flag("subgraph", part.id)] : []),
    ...lookOf(lacksResult(shot) ? { ...settings, ground: "gradient" } : settings, pictures.length > 0),
    // By itself it takes the name of the file, and what the subgraph is called after that.
    ...when(isWindow(settings) && settings.title !== stem(file), flag("title", title)),
    // Of a file that is a picture it would look for the node itself, and give up if that can be one of several.
    ...Array.map(pictures, (picture) => flag("picture", `${picture.node}=${picture.file}`)),
    ...fileFlagsOf(shot)
  ]
}

/** What someone has to know who runs the command, and where it can't draw what the page does. */
export const remarksOf = (shot: Shot): ReadonlyArray<string> => {
  const { group, isResult, lacksNotes, pictures } = shot
  return [
    "It asks the ComfyUI at 127.0.0.1:8188 what the values are called.",
    ...when(
      Array.some(pictures, (picture) => !isOwn(shot)(picture)),
      "Put the name of your own picture in place of result.png."
    ),
    ...when(lacksResult(shot), "This part doesn’t show the result, so the command puts a gradient behind it."),
    ...when(
      isResult && pictures.length === 0 && !lacksResult(shot),
      "The file is a picture itself, and the command shows it on the node that saved it."
    ),
    ...when(
      Option.exists(group, ({ hasOwnTitle }) => !hasOwnTitle),
      "This group isn’t the only one of its name, and the command draws all of them."
    ),
    ...when(Option.isSome(group) && lacksNotes, "The command shows the notes in a group too.")
  ]
}

export const program = "npx effect-comfy-cli draw"

export const commandOf = (shot: Shot): string => Array.join([program, quoted(shot.file), ...flagsOf(shot)], " ")
