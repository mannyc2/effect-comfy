/** The same picture from the command line: `comfy draw`, with what differs from what it does by itself. */
import { Array, Option } from "effect"
import { quoted } from "../../engine/shell.ts"
import { Part, type Settings } from "../../export/Settings.ts"
import { isOwn, isWindow, lacksResult, type Shot, stem } from "./shot.ts"

const flag = (name: string, value: string): string => `--${name} ${quoted(value)}`

const when = (is: boolean, one: string): ReadonlyArray<string> => (is ? [one] : [])

/** How it looks, whichever workflow it is of. */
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

/** The options, each as it is written. */
export const flagsOf = (shot: Shot): ReadonlyArray<string> => {
  const { file, group, holdsWorkflow, pictures, scale, settings, title } = shot
  const { part } = settings
  const isInside = Part.guards.Inside(part)
  return [
    ...Array.map(Option.toArray(group), (each) => flag("only", each)),
    ...(isInside ? [flag("subgraph", part.id)] : []),
    ...lookOf(lacksResult(shot) ? { ...settings, ground: "gradient" } : settings, pictures.length > 0),
    // By itself it takes the name of the file, and what the subgraph is called after that.
    ...when(isWindow(settings) && settings.title !== stem(file), flag("title", title)),
    ...Array.map(
      Array.filter(pictures, (picture) => !isOwn(shot)(picture)),
      (picture) => flag("picture", `${picture.node}=${picture.file}`)
    ),
    ...Array.map(Option.toArray(scale), (times) => flag("scale", `${times}`)),
    ...when(!holdsWorkflow, "--no-embed")
  ]
}

export const program = "npx effect-comfy-cli draw"

export const commandOf = (shot: Shot): string => Array.join([program, quoted(shot.file), ...flagsOf(shot)], " ")
