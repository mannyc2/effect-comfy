/** What a command outside this page is given of a workflow, so that it runs with the values that are set here. */
import { Array, Option, Record } from "effect"
import type { Changes } from "../engine/changes.ts"
import { nameFor, type Shown } from "../engine/fileOf.ts"
import { quoted } from "../engine/shell.ts"

export interface Taken extends Shown {
  /** Its name in ComfyUI's gallery, if it is there. */
  readonly template: string | undefined
  /** Whether someone's own file is one that they have. */
  readonly isOnDisk: boolean
}

export interface Given {
  /** A file, or the name of a workflow in the gallery. */
  readonly source: string
  /** It is a file that this page writes, so someone has to take that first. */
  readonly isWritten: boolean
  /** The values to set, as arguments. */
  readonly set: ReadonlyArray<string>
}

const settings = (changes: Changes): ReadonlyArray<string> =>
  Array.flatMap(Record.toEntries(changes), ([node, values]) =>
    Array.map(Record.toEntries(values), ([key, value]) => `--set ${quoted(`${node}.${key}=${value}`)}`)
  )

/** Where the command finds the workflow without this page. */
const known = ({ file, isOnDisk, template }: Taken): Option.Option<string> =>
  file === undefined
    ? Option.map(Option.fromUndefinedOr(template), (name) => `gallery:${name}`)
    : Option.liftPredicate(file, () => isOnDisk)

/** The file that this page writes has the changes in it. Any other is told them, by a command that can. */
export const givenTo = (command: { readonly canSet: boolean }, taken: Taken): Given =>
  Option.match(
    Option.filter(known(taken), () => command.canSet || Record.isEmptyRecord(taken.changes)),
    {
      onNone: () => ({ source: nameFor(taken), isWritten: true, set: [] }),
      onSome: (source) => ({ source, isWritten: false, set: settings(taken.changes) })
    }
  )
