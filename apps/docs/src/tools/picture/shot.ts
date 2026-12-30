/** One picture: of which file, and how it is set. The command and the code are written from this. */
import { Array, Option, type Predicate, String } from "effect"
import { type Chosen, usualSharpness } from "../../export/Chosen.ts"
import type { About } from "../../export/Drawing.ts"
import { Part, type Settings, usual } from "../../export/Settings.ts"
import type { Subject } from "./Subject.ts"

type Source = Pick<Subject, "file" | "isResult" | "pictures" | "title">

/** What a picture is called that isn't the file of the workflow. */
const someResult = "result.png"

export interface Shot {
  /** The file of the workflow. */
  readonly file: string
  /** That file is a picture that it made. */
  readonly isResult: boolean
  readonly settings: Settings
  /** What the window's tab says: in a subgraph also what that is called. */
  readonly title: string
  /** The group that it shows alone. Its title can be that of another one too, or of a node. */
  readonly group: Option.Option<About["groups"][number]>
  /** What nodes show, by their ids. The workflow's file can be such a picture itself. */
  readonly pictures: ReadonlyArray<{ readonly node: string; readonly file: string }>
  /** How many pixels a PNG has to each of the picture's, when that isn't as many as usual. */
  readonly scale: Option.Option<number>
  readonly holdsWorkflow: boolean
  /** Its author wrote notes, which this picture is without. */
  readonly lacksNotes: boolean
}

/** What the panel starts with. */
export const atFirst = ({ pictures, title }: Source): Chosen => ({
  settings: usual(title, pictures.length > 0),
  pictures,
  sharpness: usualSharpness,
  holdsWorkflow: true,
  about: null,
  hasNotes: false
})

export const shotOf = ({ file, isResult, pictures: own }: Source, chosen: Chosen): Shot => {
  const { about, hasNotes, holdsWorkflow, pictures, settings, sharpness } = chosen
  const { arrangement, notes, part, title } = settings
  const inside = Part.guards.Inside(part)
    ? Array.findFirst(about?.subgraphs ?? [], ({ id }) => id === part.id)
    : Option.none()
  return {
    file,
    isResult,
    settings,
    title: Array.join(
      Array.filter([title, ...Option.toArray(Option.map(inside, (each) => each.title))], (each) => each !== ""),
      " \u{203a} "
    ),
    group: Part.guards.Group(part)
      ? Array.findFirst(about?.groups ?? [], ({ index }) => index === part.index)
      : Option.none(),
    pictures: Array.map(pictures, ({ href, node }) => ({
      node,
      // The address of one that someone chose says nothing of its name.
      file: isResult && Array.some(own, (each) => each.href === href) ? file : someResult
    })),
    scale: Option.liftPredicate(sharpness, (scale) => scale !== usualSharpness),
    holdsWorkflow,
    lacksNotes: hasNotes && !notes && arrangement !== "saved"
  }
}

/** The name of a file without what says its format, as the command has it. */
export const stem = (file: string): string => String.replace(file, /\.[^.]+$/, "")

/**
 * Behind a part without the node that shows the result, the page puts that result all the same. The command and a program
 * take what is behind from a node, so there it is the gradient that they have without one.
 */
export const lacksResult = ({ pictures, settings: { ground } }: Shot): boolean =>
  ground === "picture" && !Array.isReadonlyArrayNonEmpty(pictures)

export const isWindow = ({ ground }: Settings): boolean => ground !== "canvas" && ground !== "nothing"

/** The file that the command and a program write. */
export const outOf = ({ file }: Shot): string => `${stem(file)}.workflow.png`

/** Whether a picture is the file of the workflow. */
export const isOwn =
  ({ file }: Shot): Predicate.Predicate<{ readonly file: string }> =>
  (picture) =>
    picture.file === file
