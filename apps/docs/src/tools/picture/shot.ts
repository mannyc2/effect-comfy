/** One picture: of which file, and how it is set. The command and the code are written from this. */
import { Array, Option, Predicate, Schema, String } from "effect"
import type { Picture } from "../../export/commands.ts"
import { pixelsOf, type Size } from "../../export/pixels.ts"
import type { Settings } from "../../export/Settings.ts"
import type { Told } from "./Heard.ts"
import type { Subject } from "./Subject.ts"

export interface Shot {
  /** The file of the workflow. */
  readonly file: string
  readonly settings: Settings
  /** What nodes show, by their ids. The workflow's file can be such a picture itself. */
  readonly pictures: ReadonlyArray<{ readonly node: string; readonly file: string }>
  /** The workflow's file is a picture that it made. */
  readonly isResult: boolean
  readonly isSvg: boolean
  /** How many pixels a PNG has to each of the picture's, when that isn't as many as usual. */
  readonly scale: Option.Option<number>
  readonly holdsWorkflow: boolean
  /** Its author wrote notes, which this picture is without. */
  readonly lacksNotes: boolean
}

const isNoted = Schema.is(Schema.Struct({ nodes: Schema.Array(Schema.Struct({ type: Schema.String })) }))
const hasNotes = (editor: unknown): boolean =>
  isNoted(editor) && Array.some(editor.nodes, ({ type }) => type === "Note" || type === "MarkdownNote")

/** One that someone chose here has an address that says nothing of its name. */
const chosen = "result.png"
const fileOf = (href: string): string =>
  String.startsWith(href, "blob:")
    ? chosen
    : Option.getOrElse(Array.last(String.split(href, "/")), () => chosen)

const usualScale = 2

/** `size` is that of the picture, and `saved` how it was written to a file last. */
export const shotOf = (
  { editor, file, isResult, pictures: own }: Pick<Subject, "editor" | "file" | "isResult" | "pictures">,
  { pictures, settings }: { readonly settings: Settings; readonly pictures: ReadonlyArray<Picture> },
  { saved, size }: { readonly saved?: Told | undefined; readonly size?: Size | undefined } = {}
): Shot => {
  const as = saved !== undefined && Predicate.isTagged(saved, "Saved") ? saved : undefined
  return {
    file,
    settings,
    pictures: Array.map(pictures, ({ href, node }) => ({
      node,
      file: isResult && Array.some(own, (each) => each.href === href) ? file : fileOf(href)
    })),
    isResult,
    isSvg: as?.format === "svg",
    scale:
      as === undefined || as.format === "svg" || size === undefined
        ? Option.none()
        : Array.findFirst([1, 3], (scale) => {
            const { width } = pixelsOf(size, scale)
            return width === as.pixels.width && width !== pixelsOf(size, usualScale).width
          }),
    holdsWorkflow: as?.holdsWorkflow ?? true,
    lacksNotes: !settings.notes && settings.arrangement !== "saved" && hasNotes(editor)
  }
}

/** The name of a file without what says its format, as the command line has it. */
export const stem = (file: string): string => String.replace(file, /\.[^.]+$/, "")

export const isWindow = ({ ground }: Settings): boolean => ground !== "canvas" && ground !== "nothing"

/** The file that a command or a program writes. */
export const outOf = ({ file, isSvg }: Shot): string => `${stem(file)}.workflow.${isSvg ? "svg" : "png"}`
