/** The file that someone takes with them: a workflow as ComfyUI's editor saves it. */
import type { Arrangement } from "../data/Doc.ts"
import { nameOf } from "../open/files.ts"
import { jsonOf } from "../value/json.ts"

/** Someone's own file has the same name, unless the page put its nodes somewhere else: that is a second one. */
export const fileOf = (options: {
  readonly id: string
  /** The name of someone's own file. */
  readonly file: string | undefined
  readonly arrangement: Arrangement
  readonly editor: unknown
}) => {
  const { arrangement, editor, file, id } = options
  const name = file === undefined ? id : `${nameOf(file)}${arrangement === "tidy" ? " tidy" : ""}`
  return { name: `${name}.json`, text: jsonOf(editor) }
}
