/** The file that someone takes with them: a workflow as ComfyUI's editor saves it. */
import { Record } from "effect"
import type { Arrangement } from "../data/Doc.ts"
import { nameOf } from "../open/files.ts"
import { jsonOf } from "../value/json.ts"
import type { Changes } from "./changes.ts"

export interface Shown {
  readonly id: string
  /** The name of someone's own file. */
  readonly file: string | undefined
  readonly changes: Changes
  readonly arrangement: Arrangement
}

/** Someone's own file has the same name, unless the page has something else in it: that is a second one. */
export const nameFor = ({ arrangement, changes, file, id }: Shown): string =>
  file === undefined
    ? `${id}.json`
    : `${nameOf(file)}${Record.isEmptyRecord(changes) ? (arrangement === "saved" ? "" : ` ${arrangement}`) : " changed"}.json`

export const fileOf = (shown: Shown, editor: unknown) => ({ name: nameFor(shown), text: jsonOf(editor) })
