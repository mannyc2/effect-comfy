/** The same picture from the command line: `comfy draw`, with what differs from what it does by itself. */
import { Array, Option } from "effect"
import { quoted } from "../../engine/shell.ts"
import { Part, type Settings } from "../../export/Settings.ts"
import { isWindow, outOf, type Shot, stem } from "./shot.ts"

/** An option of the command, as it is written, by the name that tells it from the others. */
export type Flag = readonly [name: string, written: string]

const flag = (name: string, value: string): Flag => [name, `--${name} ${quoted(value)}`]

const when = (is: boolean, one: Flag): ReadonlyArray<Flag> => (is ? [one] : [])

/** How it looks, whichever workflow it is of. */
export const lookOf = (settings: Settings, hasPicture: boolean): ReadonlyArray<Flag> => {
  const { arrangement, colors, ground, look, notes, size } = settings
  return [
    ...when(size !== "fit", flag("size", size)),
    ...when(arrangement !== "tidy", flag("layout", arrangement)),
    // At a size that leaves the text small, the command would pick the overview by itself.
    ...when(look !== "nodes2" || size !== "fit", flag("look", look)),
    ...when(colors !== "dark", flag("theme", colors)),
    ...when(ground === "canvas", ["bare", "--bare"]),
    ...when(ground === "nothing", ["transparent", "--transparent"]),
    // It takes the picture that it shows, and a gradient without one.
    ...when(isWindow(settings) && ground !== (hasPicture ? "picture" : "gradient"), flag("backdrop", ground)),
    ...when(notes && arrangement !== "saved", ["notes", "--notes"])
  ]
}

export const flagsOf = (shot: Shot): ReadonlyArray<Flag> => {
  const { file, holdsWorkflow, isSvg, scale, settings } = shot
  // The command shows the picture that it reads the workflow from by itself.
  const pictures = Array.filter(shot.pictures, (picture) => picture.file !== file)
  return [
    ...Part.match(settings.part, {
      Whole: () => [],
      Group: ({ title }) => [flag("only", title)],
      Inside: ({ id }) => [flag("subgraph", id)]
    }),
    ...lookOf(settings, shot.pictures.length > 0),
    ...when(isWindow(settings) && settings.title !== stem(file), flag("title", settings.title)),
    ...Array.map(pictures, ({ file: picture, node }) => flag("picture", `${node}=${picture}`)),
    ...Array.map(Array.fromOption(Option.map(scale, (times) => `${times}`)), (times) => flag("scale", times)),
    ...when(!holdsWorkflow, ["embed", "--no-embed"]),
    ...when(isSvg, flag("out", outOf(shot)))
  ]
}

export const program = "npx effect-comfy-cli draw"

export const commandOf = (shot: Shot): string =>
  Array.join([program, quoted(shot.file), ...Array.map(flagsOf(shot), ([, written]) => written)], " ")
