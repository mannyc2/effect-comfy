/** Text of more than a line. It is as high as what is in it, up to a point. */
import type { Html } from "effect/ui/html"
import { onKey, onText } from "./typing.ts"

export const TextBox = <M>(
  h: Html.H<M>,
  options: {
    readonly name: string
    readonly value: string
    readonly onSet: (value: string) => M
    /** For the Enter key. A new line then takes Shift with it. */
    readonly onEnter?: M
  }
) => {
  const { name, onEnter, onSet, value } = options
  /*
   * `h.textarea` takes no children. When a browser takes over the server's
   * page, Effect 4.2.0 then removes the text in it as nobody's, and sends
   * the empty box as what someone typed. As its child, the text stays.
   */
  const box = h
    .el("textarea")
    .attrs({ class: "textbox field-box", "aria-label": name, rows: "2", spellcheck: "false" })
    .prop("value", value)
    .children(value)
    .on("input", onText(onSet))
  return onEnter === undefined ? box : box.on("keydown", onKey("Enter", onEnter), { preventDefault: true })
}
